//! Page restoration models, run with ONNX Runtime and downloaded on first
//! use at a pinned commit, like every model. A chain runs in order, each
//! model's output feeding the next, tiled with overlap so a whole page
//! never has to fit in one tensor.
//!
//! - 1xDeJPG (RealPLKSR, Phips): CC BY 4.0. The ONNX export is a third
//!   party's fixed 256x256 tile graph.
//! - 1x Bendel Halftone (SwinIR): CC BY 4.0. The ONNX export is a third
//!   party's; its input wants sides that are multiples of 8.
//! - 2x AnimeSharpV3 and 4x UltraSharp (Kim2091): CC BY-NC-SA 4.0,
//!   non-commercial, author-hosted ONNX. Downloading on demand does not
//!   lift the non-commercial term; the interface labels them so.
//! - MangaJaNai / IllustrationJaNai (the-database): CC BY-NC 4.0,
//!   non-commercial. The curated ONNX conversions (Lolle2000la,
//!   v3.0.0-onnx) ship as release archives, so they are pinned by the
//!   archive's and the model's SHA-256 and extracted on first use.
//!   MangaJaNai is black-and-white and specialised by page height; the
//!   automatic entry picks the 2x model for the page's height.
//!   IllustrationJaNai is the colour line.

use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use image::{DynamicImage, Rgba, RgbaImage, imageops::FilterType};
use koharu_runtime::{Backend, Device, ReleaseArchive, Repository};
use serde::{Deserialize, Serialize};

/// One restoration model a chain can hold.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[derive(specta::Type)]
pub enum RestoreModel {
    /// 1xDeJPG: removes JPEG artefacts without changing size.
    #[serde(rename = "1x-dejpg")]
    Dejpg,
    /// Bendel Halftone: removes halftone screening without changing size.
    #[serde(rename = "1x-dehalftone")]
    Dehalftone,
    /// 2x AnimeSharpV3: upscales line art and anime twice.
    #[serde(rename = "2x-animesharp")]
    AnimeSharp,
    /// 4x UltraSharp: upscales photographs four times.
    #[serde(rename = "4x-ultrasharp")]
    UltraSharp,
    /// MangaJaNai automatic: black-and-white manga 2x, the model chosen
    /// by the page's height (1200p-2048p).
    #[serde(rename = "2x-mangajanai-auto")]
    MangaJaNaiAuto,
    /// IllustrationJaNai V3detail 2x: colour, keeps detail and texture.
    #[serde(rename = "2x-illustrationjanai-v3detail")]
    IllustrationDetail,
    /// IllustrationJaNai V3denoise 2x: colour, cleans halftone/JPEG.
    #[serde(rename = "2x-illustrationjanai-v3denoise")]
    IllustrationDenoise,
    /// IllustrationJaNai V1 4x ESRGAN: light colour upscale.
    #[serde(rename = "4x-illustrationjanai-v1")]
    IllustrationV1,
}

impl RestoreModel {
    /// The built-in model an id names, if any.
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|model| model.id() == id)
    }

    pub const ALL: [Self; 8] = [
        Self::Dejpg,
        Self::Dehalftone,
        Self::AnimeSharp,
        Self::UltraSharp,
        Self::MangaJaNaiAuto,
        Self::IllustrationDetail,
        Self::IllustrationDenoise,
        Self::IllustrationV1,
    ];

    /// The model's stable id, as configuration and the interface name it.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Dejpg => "1x-dejpg",
            Self::Dehalftone => "1x-dehalftone",
            Self::AnimeSharp => "2x-animesharp",
            Self::UltraSharp => "4x-ultrasharp",
            Self::MangaJaNaiAuto => "2x-mangajanai-auto",
            Self::IllustrationDetail => "2x-illustrationjanai-v3detail",
            Self::IllustrationDenoise => "2x-illustrationjanai-v3denoise",
            Self::IllustrationV1 => "4x-illustrationjanai-v1",
        }
    }

    /// How much bigger the model makes its input.
    #[must_use]
    pub fn scale(self) -> u32 {
        match self {
            Self::Dejpg | Self::Dehalftone => 1,
            Self::AnimeSharp
            | Self::MangaJaNaiAuto
            | Self::IllustrationDetail
            | Self::IllustrationDenoise => 2,
            Self::UltraSharp | Self::IllustrationV1 => 4,
        }
    }

    /// The licence the weights carry, shown before any download.
    #[must_use]
    pub fn license(self) -> &'static str {
        match self {
            Self::Dejpg | Self::Dehalftone => "CC BY 4.0",
            Self::AnimeSharp | Self::UltraSharp => "CC BY-NC-SA 4.0",
            Self::MangaJaNaiAuto
            | Self::IllustrationDetail
            | Self::IllustrationDenoise
            | Self::IllustrationV1 => "CC BY-NC 4.0",
        }
    }

    /// The MangaJaNai height class for a page `height` tall, as the
    /// suite names it; `None` for every other model.
    #[must_use]
    pub fn manga_height(self, height: u32) -> Option<&'static str> {
        match self {
            Self::MangaJaNaiAuto => Some(manga_model(height).0),
            _ => None,
        }
    }

    /// The id a run records: the automatic entry names its height class.
    #[must_use]
    pub fn resolved_id(self, height: u32) -> String {
        match self.manga_height(height) {
            Some(class) => format!("{}-{class}", self.id()),
            None => self.id().to_owned(),
        }
    }

    async fn resolve(self, height: u32) -> Result<std::path::PathBuf> {
        match self {
            Self::Dejpg => {
                huggingface(
                    "nesaorg/1xDeJPG_realplksr_otf_fp32_fullyoptimized",
                    "29a817ea2316bcf1f36c60dfc72dd510e9a24444",
                    "1xDeJPG_realplksr_otf_fp32_fullyoptimized.onnx",
                )
                .await
            }
            Self::Dehalftone => {
                huggingface(
                    "colpona/dejpeg-models",
                    "8b3a030943c31183e0fc2d3f7ce6ec4001064b85",
                    "onnx/slow/1x_Bendel_Halftone-fp32.onnx",
                )
                .await
            }
            Self::AnimeSharp => {
                huggingface(
                    "Kim2091/AnimeSharpV3",
                    "f22f9185d715491586ace0eb2a3acd7b4f49a6d6",
                    "2x-AnimeSharpV3-fp32.onnx",
                )
                .await
            }
            Self::UltraSharp => {
                huggingface(
                    "Kim2091/UltraSharp",
                    "920fe218c211f831b43cb30327f203e2b59f5dab",
                    "ONNX/4x-UltraSharp-fp32-opset17.onnx",
                )
                .await
            }
            Self::MangaJaNaiAuto => {
                let (_, entry, sha256) = manga_model(height);
                janai(
                    "MangaJaNai_V1_ONNX.zip",
                    "2f640c2debcd99618890a5b115e7d6790f2c3de110fc5e15bedcf622c2b4b190",
                    entry,
                    sha256,
                )
                .resolve()
                .await
            }
            Self::IllustrationDetail => {
                janai(
                    "IllustrationJaNai_V3detail_ONNX.zip",
                    "03853d2185ad53c2fe5d38de9ace8a0b2855c6a508baa1d86124a4a2cd289d6f",
                    "2x_IllustrationJaNai_V3detail_FDAT_M_unshuffle_40k_fp16.onnx",
                    "f1de529a149c3290180e04421dd33e78b471392e2fc29ac382050ffd153a51ec",
                )
                .resolve()
                .await
            }
            Self::IllustrationDenoise => {
                janai(
                    "IllustrationJaNai_V3denoise_ONNX.zip",
                    "d5cbeee6175b34357c1bb02dbab6408f2d7ba5e50919fc81c16a3928edfc4607",
                    "2x_IllustrationJaNai_V3denoise_FDAT_M_unshuffle_30k_fp16.onnx",
                    "c731f071ef59a823034950de567795f01412b9a64be6fee5f6ed7c2691863798",
                )
                .resolve()
                .await
            }
            Self::IllustrationV1 => {
                janai(
                    "IllustrationJaNai_V1_ONNX.zip",
                    "9696715934533d9f6ca824b0f8eec1057e6df381695daa0a58b0a6378ada1baa",
                    "4x_IllustrationJaNai_V1_ESRGAN_135k.onnx",
                    "ca27ada700d717d01492c7765c672bf6dc57df3395794ff152fdaeca9e9e082f",
                )
                .resolve()
                .await
            }
        }
    }
}

/// A pinned Hugging Face file, downloaded on first use.
async fn huggingface(
    repository: &'static str,
    commit: &'static str,
    file: &'static str,
) -> Result<std::path::PathBuf> {
    let [path] = Repository::model(repository, commit)
        .resolve([file])
        .await?;
    Ok(path)
}

/// One curated JaNai model inside its pinned release archive.
fn janai(
    archive: &'static str,
    archive_sha256: &'static str,
    entry: &'static str,
    entry_sha256: &'static str,
) -> ReleaseArchive {
    // The URL is built from the archive name so the two cannot drift.
    let url: &'static str = match archive {
        "MangaJaNai_V1_ONNX.zip" => {
            "https://github.com/Lolle2000la/MangaJaNai/releases/download/v3.0.0-onnx/MangaJaNai_V1_ONNX.zip"
        }
        "IllustrationJaNai_V3detail_ONNX.zip" => {
            "https://github.com/Lolle2000la/MangaJaNai/releases/download/v3.0.0-onnx/IllustrationJaNai_V3detail_ONNX.zip"
        }
        "IllustrationJaNai_V3denoise_ONNX.zip" => {
            "https://github.com/Lolle2000la/MangaJaNai/releases/download/v3.0.0-onnx/IllustrationJaNai_V3denoise_ONNX.zip"
        }
        _ => {
            "https://github.com/Lolle2000la/MangaJaNai/releases/download/v3.0.0-onnx/IllustrationJaNai_V1_ONNX.zip"
        }
    };
    ReleaseArchive::new(
        "Lolle2000la/MangaJaNai/v3.0.0-onnx",
        url,
        archive_sha256,
        entry,
        entry_sha256,
    )
}

/// The MangaJaNai 2x model for a page `height` tall: its height class,
/// archive entry and SHA-256, in the suite's own height ranges.
fn manga_model(height: u32) -> (&'static str, &'static str, &'static str) {
    match height {
        0..=1250 => (
            "1200p",
            "2x_MangaJaNai_1200p_V1_ESRGAN_70k.onnx",
            "c827cc5093c4b52137a045e13186a6156e17c956c2e093b8176a683784e8bd7f",
        ),
        1251..=1350 => (
            "1300p",
            "2x_MangaJaNai_1300p_V1_ESRGAN_75k.onnx",
            "97a0ea9069ac5f2e321c6a29ea128b94ddb62952acb9bc590d01f1ae43dab109",
        ),
        1351..=1450 => (
            "1400p",
            "2x_MangaJaNai_1400p_V1_ESRGAN_70k.onnx",
            "36bc722effe99547e1c8f7d07540c9f9c1661bd1c08f4856dbd12b5662568195",
        ),
        1451..=1550 => (
            "1500p",
            "2x_MangaJaNai_1500p_V1_ESRGAN_90k.onnx",
            "8b2ae07d0299888aec0eef5e0593b78aed1ebabe4796942bca35d8f103a52799",
        ),
        1551..=1760 => (
            "1600p",
            "2x_MangaJaNai_1600p_V1_ESRGAN_90k.onnx",
            "787a24e17363c2eb148c8ba3967dbc02fb3c285bcf8ed6df3fd45b08e9305057",
        ),
        1761..=1984 => (
            "1920p",
            "2x_MangaJaNai_1920p_V1_ESRGAN_70k.onnx",
            "de2849f24f4007662315df231cea49597a6760cdc7c746f5db0d46dd4e8683af",
        ),
        _ => (
            "2048p",
            "2x_MangaJaNai_2048p_V1_ESRGAN_95k.onnx",
            "807473a147a603fab5134fed6dcd5604a851da0dfd7412252a77622e83206320",
        ),
    }
}

impl std::fmt::Display for RestoreModel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.id())
    }
}

/// A user's own ONNX restoration model; scale 1, 2 or 4 (0 = ask).
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct CustomRestoreModel {
    pub id: String,
    pub name: String,
    pub path: String,
    pub scale: u32,
}

/// One step of a chain: a built-in model or one of the user's own.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RestoreStep {
    Builtin(RestoreModel),
    Custom(CustomRestoreModel),
}

impl RestoreStep {
    #[must_use]
    pub fn id(&self) -> String {
        match self {
            Self::Builtin(model) => model.id().to_owned(),
            Self::Custom(model) => model.id.clone(),
        }
    }
    #[must_use]
    pub fn scale(&self) -> u32 {
        match self {
            Self::Builtin(model) => model.scale(),
            Self::Custom(model) => model.scale.max(1),
        }
    }
    #[must_use]
    pub fn license(&self) -> &'static str {
        match self {
            Self::Builtin(model) => model.license(),
            Self::Custom(_) => "propio",
        }
    }
    #[must_use]
    pub fn manga_height(&self, height: u32) -> Option<&'static str> {
        match self {
            Self::Builtin(model) => model.manga_height(height),
            Self::Custom(_) => None,
        }
    }
    #[must_use]
    pub fn resolved_id(&self, height: u32) -> String {
        match self {
            Self::Builtin(model) => model.resolved_id(height),
            Self::Custom(model) => model.id.clone(),
        }
    }
    async fn resolve(&self, height: u32) -> Result<std::path::PathBuf> {
        match self {
            Self::Builtin(model) => model.resolve(height).await,
            Self::Custom(model) => {
                ensure!(
                    matches!(model.scale, 1 | 2 | 4),
                    "{} needs a scale of 1x, 2x or 4x",
                    model.name
                );
                let path = std::path::PathBuf::from(&model.path);
                ensure!(
                    path.is_file(),
                    "{} is missing at {}",
                    model.name,
                    model.path
                );
                Ok(path)
            }
        }
    }
}

/// The scale a file name declares (`2x_...`, `...-4x.onnx`), if any.
#[must_use]
pub fn scale_from_name(name: &str) -> u32 {
    let lower = name.to_ascii_lowercase();
    for scale in [1u32, 2, 4] {
        let mark = format!("{scale}x");
        let mut at = 0;
        while let Some(found) = lower[at..].find(&mark) {
            let start = at + found;
            let before_ok = start == 0 || !lower.as_bytes()[start - 1].is_ascii_alphanumeric();
            let after = start + mark.len();
            let after_ok = after >= lower.len()
                || !lower.as_bytes()[after].is_ascii_alphanumeric()
                || name.as_bytes()[after].is_ascii_uppercase();
            if before_ok && after_ok {
                return scale;
            }
            at = start + 1;
        }
    }
    0
}

/// The tile side every model is fed. DeJPG's export is fixed at 256; the
/// others take any side, and 256 keeps a page's tiles bounded.
const TILE: u32 = 256;
/// How far neighbouring tiles overlap, in input pixels, feathered away.
const OVERLAP: u32 = 32;

/// A loaded chain: one session per step, in chain order.
pub struct Restore {
    steps: Vec<(RestoreStep, Mutex<ort::session::Session>)>,
    /// The execution provider the sessions run on: `DirectML` on a
    /// Windows GPU, `CoreML` on macOS, `CPU` otherwise.
    provider: &'static str,
}

impl Restore {
    /// Downloads (first use) and loads every model of `chain` for a page
    /// `page_height` tall, which the automatic MangaJaNai entry reads to
    /// pick its height class as the picture reaches it.
    pub async fn load(chain: &[RestoreStep], page_height: u32) -> Result<Self> {
        ensure!(!chain.is_empty(), "a restore chain needs a model");
        let mut paths = Vec::with_capacity(chain.len());
        let mut height = page_height;
        for model in chain {
            let path = model
                .resolve(height)
                .await
                .with_context(|| format!("failed to download {}", model.id()))?;
            paths.push(path);
            height = height.saturating_mul(model.scale());
        }
        crate::western_ocr::init_runtime()?;
        let mut steps = Vec::with_capacity(chain.len());
        let mut provider = "CPU";
        for (model, path) in chain.iter().zip(paths) {
            let (session, used) =
                session(&path).with_context(|| format!("couldn't load {}", model.id()))?;
            provider = used;
            steps.push((model.clone(), Mutex::new(session)));
        }
        Ok(Self { steps, provider })
    }

    /// The execution provider the chain runs on, for the interface to
    /// name beside the tiles: `DirectML`, `CoreML` or `CPU`.
    #[must_use]
    pub fn provider(&self) -> &'static str {
        self.provider
    }

    /// `image` through every step in order. Alpha is carried through,
    /// resized with the picture; the models see RGB only.
    pub fn inference(&self, image: &DynamicImage) -> Result<RgbaImage> {
        self.inference_reporting(image, &mut |_, _, _| {})
    }

    /// `inference`, telling `report` after every tile: the model running,
    /// tiles done, and tiles over the whole chain, so a page that takes
    /// minutes on the CPU shows honest movement instead of sitting at 0%.
    pub fn inference_reporting(
        &self,
        image: &DynamicImage,
        report: &mut dyn FnMut(&RestoreStep, usize, usize),
    ) -> Result<RgbaImage> {
        // Tiles each step runs, as the picture grows through the chain.
        let (mut width, mut height) = (image.width(), image.height());
        let mut counts = Vec::with_capacity(self.steps.len());
        for (model, _) in &self.steps {
            counts.push(tile_starts(width).len() * tile_starts(height).len());
            width *= model.scale();
            height *= model.scale();
        }
        let total: usize = counts.iter().sum();
        let mut done = 0;
        let mut current = image.to_rgba8();
        for ((model, session), count) in self.steps.iter().zip(counts) {
            report(model, done, total);
            let mut at = 0;
            current = run_tiled(model, session, &current, &mut |ran| {
                at = ran;
                report(model, done + at, total);
            })?;
            done += count;
        }
        Ok(current)
    }
}

/// A session for one model, on the GPU when the platform provider
/// registers (DirectML on Windows, CoreML on macOS) and on the CPU when
/// it does not (no GPU, or the runtime beside the executable is a CPU
/// build). DirectML wants sequential execution and no memory pattern,
/// and registration is made to error instead of failing silently, so
/// the provider named is the provider running.
pub(crate) fn session(path: &std::path::Path) -> Result<(ort::session::Session, &'static str)> {
    session_inner(path, true)
}

/// A session for a large detector on the device models already use.
/// DirectML picks its own default adapter, so it is only trusted when
/// that device is a discrete CUDA/ROCm GPU; an integrated or Vulkan
/// device (an Intel UHD, for one) shares system memory, and the
/// western layout model exhausted it there and then took the process
/// down while falling back. Those run on CPU from the start. CoreML
/// on Metal keeps the GPU path, unified memory included.
pub(crate) fn session_on(
    path: &std::path::Path,
    device: &Device,
) -> Result<(ort::session::Session, &'static str)> {
    session_inner(path, gpu_session_allowed(device))
}

fn gpu_session_allowed(device: &Device) -> bool {
    match device.backend {
        Backend::Cuda { .. } | Backend::Rocm { .. } => !device.integrated,
        Backend::Metal => true,
        Backend::Cpu | Backend::Vulkan => false,
    }
}

fn session_inner(
    path: &std::path::Path,
    gpu_allowed: bool,
) -> Result<(ort::session::Session, &'static str)> {
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = gpu_allowed;
    #[cfg(any(windows, target_os = "macos"))]
    if gpu_allowed {
        #[cfg(windows)]
        let (provider, name) = (
            ort::execution_providers::DirectMLExecutionProvider::default()
                .build()
                .error_on_failure(),
            "DirectML",
        );
        #[cfg(target_os = "macos")]
        let (provider, name) = (
            ort::execution_providers::coreml::CoreMLExecutionProvider::default()
                .build()
                .error_on_failure(),
            "CoreML",
        );
        let gpu = ort::session::Session::builder()
            .map_err(|error| anyhow::anyhow!("{error}"))
            .and_then(|builder| {
                builder
                    .with_parallel_execution(false)
                    .map_err(|error| anyhow::anyhow!("{error}"))
            })
            .and_then(|builder| {
                builder
                    .with_memory_pattern(false)
                    .map_err(|error| anyhow::anyhow!("{error}"))
            })
            .and_then(|builder| {
                builder
                    .with_execution_providers([provider])
                    .map_err(|error| anyhow::anyhow!("{error}"))
            })
            .and_then(|builder| {
                builder
                    .commit_from_file(path)
                    .map_err(|error| anyhow::anyhow!("{error}"))
            });
        match gpu {
            Ok(session) => return Ok((session, name)),
            Err(error) => {
                eprintln!("restore: {name} unavailable ({error}); running on CPU");
            }
        }
    }
    Ok((cpu_session(path)?, "CPU"))
}

/// A CPU-only session: the fallback when a GPU provider registers but
/// fails while running (DirectML's fused convolution, for one), so the
/// model still runs instead of the stage losing it. Sequential, with
/// no memory pattern and no CPU arena: a fallback starts on a machine
/// that just ran out of memory, so it must not reserve a second
/// working set up front.
pub(crate) fn cpu_session(path: &std::path::Path) -> Result<ort::session::Session> {
    let cpu = ort::execution_providers::CPUExecutionProvider::default()
        .with_arena_allocator(false)
        .build()
        .error_on_failure();
    ort::session::Session::builder()
        .map_err(|error| anyhow::anyhow!("{error}"))?
        .with_parallel_execution(false)
        .map_err(|error| anyhow::anyhow!("{error}"))?
        .with_memory_pattern(false)
        .map_err(|error| anyhow::anyhow!("{error}"))?
        .with_execution_providers([cpu])
        .map_err(|error| anyhow::anyhow!("{error}"))?
        .commit_from_file(path)
        .map_err(|error| anyhow::anyhow!("{error}"))
}

/// One model over a whole picture, tile by tile with feathered overlap.
fn run_tiled(
    model: &RestoreStep,
    session: &Mutex<ort::session::Session>,
    image: &RgbaImage,
    report: &mut dyn FnMut(usize),
) -> Result<RgbaImage> {
    let (width, height) = image.dimensions();
    let scale = model.scale();
    let (out_width, out_height) = (width * scale, height * scale);
    let mut sum = vec![0f32; (out_width * out_height * 3) as usize];
    let mut weight = vec![0f32; (out_width * out_height) as usize];
    let mut ran_tiles = 0;
    for top in tile_starts(height) {
        for left in tile_starts(width) {
            let tile = crop_padded(image, left, top, TILE, TILE);
            let ran = run_tile(model, session, &tile)
                .with_context(|| format!("{} tile at {left},{top}", model.id()))?;
            ran_tiles += 1;
            report(ran_tiles);
            ensure!(
                ran.dimensions() == (TILE * scale, TILE * scale),
                "{} returned {:?}, expected {}x{}",
                model.id(),
                ran.dimensions(),
                TILE * scale,
                TILE * scale
            );
            blend(
                &ran,
                left * scale,
                top * scale,
                OVERLAP * scale,
                &mut sum,
                &mut weight,
                out_width,
                out_height,
            );
        }
    }
    let mut out = RgbaImage::new(out_width, out_height);
    // Alpha rides along untouched but for the resize.
    let alpha = image::imageops::resize(
        &image::GrayImage::from_fn(width, height, |x, y| {
            image::Luma([image.get_pixel(x, y)[3]])
        }),
        out_width,
        out_height,
        FilterType::Lanczos3,
    );
    for y in 0..out_height {
        for x in 0..out_width {
            let at = (y * out_width + x) as usize;
            let w = weight[at].max(f32::EPSILON);
            let channel = |c: usize| ((sum[at * 3 + c] / w).clamp(0.0, 255.0)).round() as u8;
            out.put_pixel(
                x,
                y,
                Rgba([channel(0), channel(1), channel(2), alpha.get_pixel(x, y)[0]]),
            );
        }
    }
    Ok(out)
}

/// Tile origins along a side of `length`: every `TILE - OVERLAP`, the last
/// pulled back so its tile ends at the side (padding covers a short side).
fn tile_starts(length: u32) -> Vec<u32> {
    if length <= TILE {
        return vec![0];
    }
    let step = TILE - OVERLAP;
    let mut starts: Vec<u32> = (0..)
        .map(|i| i * step)
        .take_while(|&s| s + TILE < length)
        .collect();
    starts.push(length - TILE);
    starts
}

/// The `width`x`height` crop at (`left`, `top`), edge pixels repeated past
/// the picture, so a fixed-size graph always gets its tile.
fn crop_padded(image: &RgbaImage, left: u32, top: u32, width: u32, height: u32) -> RgbaImage {
    RgbaImage::from_fn(width, height, |x, y| {
        *image.get_pixel(
            (left + x).min(image.width() - 1),
            (top + y).min(image.height() - 1),
        )
    })
}

/// Adds a ran tile into the accumulation at (`left`, `top`), feathering
/// `overlap` pixels at each edge that has a neighbour past it.
#[allow(clippy::too_many_arguments)]
fn blend(
    tile: &RgbaImage,
    left: u32,
    top: u32,
    overlap: u32,
    sum: &mut [f32],
    weight: &mut [f32],
    out_width: u32,
    out_height: u32,
) {
    let ramp = |at: u32, side: u32, edge: bool| -> f32 {
        if !edge || overlap == 0 {
            return 1.0;
        }
        let into = at.min(side - 1 - at);
        ((into as f32 + 0.5) / overlap as f32).min(1.0)
    };
    for y in 0..tile.height() {
        let oy = top + y;
        if oy >= out_height {
            break;
        }
        let wy = ramp(
            y,
            tile.height(),
            top > 0 || top + tile.height() < out_height,
        );
        for x in 0..tile.width() {
            let ox = left + x;
            if ox >= out_width {
                break;
            }
            let wx = ramp(x, tile.width(), left > 0 || left + tile.width() < out_width);
            let w = wx * wy;
            let at = (oy * out_width + ox) as usize;
            let pixel = tile.get_pixel(x, y);
            for c in 0..3 {
                sum[at * 3 + c] += f32::from(pixel[c]) * w;
            }
            weight[at] += w;
        }
    }
}

/// One 256x256 tile through the model: RGB 0-1 in, RGB 0-1 out, clamped.
/// The JaNai V3 exports may take and return fp16; the session's own input
/// type decides, so an fp32 graph and an fp16 one both run.
fn run_tile(
    model: &RestoreStep,
    session: &Mutex<ort::session::Session>,
    tile: &RgbaImage,
) -> Result<RgbaImage> {
    let side = TILE as usize;
    let mut input = vec![0f32; 3 * side * side];
    for (x, y, pixel) in tile.enumerate_pixels() {
        for c in 0..3 {
            input[c * side * side + (y as usize) * side + x as usize] = f32::from(pixel[c]) / 255.0;
        }
    }
    let mut session = session
        .lock()
        .map_err(|_| anyhow::anyhow!("restore session lock poisoned"))?;
    let half_input = matches!(
        session.inputs.first().map(|input| &input.input_type),
        Some(ort::value::ValueType::Tensor {
            ty: ort::tensor::TensorElementType::Float16,
            ..
        })
    );
    let outputs = if half_input {
        let input: Vec<half::f16> = input
            .iter()
            .map(|value| half::f16::from_f32(*value))
            .collect();
        let tensor =
            ort::value::Tensor::from_array(([1usize, 3, side, side], input.into_boxed_slice()))
                .map_err(|error| anyhow::anyhow!("{error}"))?;
        session
            .run(ort::inputs![tensor])
            .with_context(|| format!("{} failed", model.id()))?
    } else {
        let tensor =
            ort::value::Tensor::from_array(([1usize, 3, side, side], input.into_boxed_slice()))
                .map_err(|error| anyhow::anyhow!("{error}"))?;
        session
            .run(ort::inputs![tensor])
            .with_context(|| format!("{} failed", model.id()))?
    };
    let (shape, data): (Vec<i64>, Vec<f32>) = match outputs[0].try_extract_tensor::<f32>() {
        Ok((shape, data)) => (shape.to_vec(), data.to_vec()),
        Err(_) => {
            let (shape, data) = outputs[0]
                .try_extract_tensor::<half::f16>()
                .map_err(|error| anyhow::anyhow!("{error}"))?;
            (
                shape.to_vec(),
                data.iter().map(|value| value.to_f32()).collect(),
            )
        }
    };
    let scale = model.scale() as usize;
    ensure!(
        shape.len() == 4 && shape[0] == 1 && shape[1] == 3,
        "{} output shape {shape:?}",
        model.id()
    );
    let (out_h, out_w) = (shape[2] as usize, shape[3] as usize);
    ensure!(
        out_w == side * scale && out_h == side * scale,
        "{} returned {out_w}x{out_h} for a {side}x{side} tile",
        model.id()
    );
    let mut out = RgbaImage::new(out_w as u32, out_h as u32);
    for y in 0..out_h {
        for x in 0..out_w {
            let channel = |c: usize| {
                (data[c * out_w * out_h + y * out_w + x].clamp(0.0, 1.0) * 255.0).round() as u8
            };
            out.put_pixel(
                x as u32,
                y as u32,
                Rgba([channel(0), channel(1), channel(2), 255]),
            );
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_detectors_skip_directml_on_shared_memory_devices() {
        let device = |backend, integrated| Device {
            name: "GPU0".to_owned(),
            index: 0,
            description: "GPU".to_owned(),
            backend,
            integrated,
        };
        // The laptop that crashed: Intel UHD through Vulkan.
        assert!(!gpu_session_allowed(&device(Backend::Vulkan, false)));
        assert!(!gpu_session_allowed(&device(Backend::Cpu, false)));
        assert!(!gpu_session_allowed(&device(
            Backend::Cuda {
                compute_capability: 120
            },
            true
        )));
        assert!(gpu_session_allowed(&device(
            Backend::Cuda {
                compute_capability: 120
            },
            false
        )));
        assert!(gpu_session_allowed(&device(Backend::Metal, true)));
    }

    #[test]
    fn tiles_cover_a_side_without_gaps() {
        assert_eq!(tile_starts(100), vec![0]);
        assert_eq!(tile_starts(256), vec![0]);
        assert_eq!(tile_starts(257), vec![0, 1]);
        let starts = tile_starts(2000);
        assert_eq!(*starts.last().unwrap(), 2000 - TILE);
        for pair in starts.windows(2) {
            assert!(pair[1] - pair[0] <= TILE - OVERLAP);
        }
    }

    #[test]
    fn manga_height_classes_follow_the_suite_ranges() {
        assert_eq!(manga_model(1200).0, "1200p");
        assert_eq!(manga_model(1250).0, "1200p");
        assert_eq!(manga_model(1251).0, "1300p");
        assert_eq!(manga_model(1760).0, "1600p");
        assert_eq!(manga_model(1761).0, "1920p");
        assert_eq!(manga_model(4000).0, "2048p");
        assert_eq!(
            RestoreModel::MangaJaNaiAuto.resolved_id(1400),
            "2x-mangajanai-auto-1400p"
        );
    }

    #[test]
    fn scale_comes_from_the_file_name() {
        assert_eq!(scale_from_name("2x_MangaJaNai_1400p.onnx"), 2);
        assert_eq!(scale_from_name("modelo-4x.onnx"), 4);
        assert_eq!(scale_from_name("1xDeJPG.onnx"), 1);
        assert_eq!(scale_from_name("limpiar.onnx"), 0);
        assert_eq!(scale_from_name("v12x.onnx"), 0);
    }

    #[test]
    fn a_chain_scales_by_its_models() {
        let scale: u32 = [RestoreModel::Dejpg, RestoreModel::AnimeSharp]
            .iter()
            .map(|model| model.scale())
            .product();
        assert_eq!(scale, 2);
    }
}
