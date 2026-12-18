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

use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use image::{DynamicImage, Rgba, RgbaImage, imageops::FilterType};
use koharu_runtime::Repository;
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
}

impl RestoreModel {
    pub const ALL: [Self; 4] = [
        Self::Dejpg,
        Self::Dehalftone,
        Self::AnimeSharp,
        Self::UltraSharp,
    ];

    /// The model's stable id, as configuration and the interface name it.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Dejpg => "1x-dejpg",
            Self::Dehalftone => "1x-dehalftone",
            Self::AnimeSharp => "2x-animesharp",
            Self::UltraSharp => "4x-ultrasharp",
        }
    }

    /// How much bigger the model makes its input.
    #[must_use]
    pub fn scale(self) -> u32 {
        match self {
            Self::Dejpg | Self::Dehalftone => 1,
            Self::AnimeSharp => 2,
            Self::UltraSharp => 4,
        }
    }

    /// The licence the weights carry, shown before any download.
    #[must_use]
    pub fn license(self) -> &'static str {
        match self {
            Self::Dejpg | Self::Dehalftone => "CC BY 4.0",
            Self::AnimeSharp | Self::UltraSharp => "CC BY-NC-SA 4.0",
        }
    }

    fn source(self) -> (Repository, &'static str) {
        match self {
            Self::Dejpg => (
                Repository::model(
                    "nesaorg/1xDeJPG_realplksr_otf_fp32_fullyoptimized",
                    "29a817ea2316bcf1f36c60dfc72dd510e9a24444",
                ),
                "1xDeJPG_realplksr_otf_fp32_fullyoptimized.onnx",
            ),
            Self::Dehalftone => (
                Repository::model(
                    "colpona/dejpeg-models",
                    "8b3a030943c31183e0fc2d3f7ce6ec4001064b85",
                ),
                "onnx/slow/1x_Bendel_Halftone-fp32.onnx",
            ),
            Self::AnimeSharp => (
                Repository::model(
                    "Kim2091/AnimeSharpV3",
                    "f22f9185d715491586ace0eb2a3acd7b4f49a6d6",
                ),
                "2x-AnimeSharpV3-fp32.onnx",
            ),
            Self::UltraSharp => (
                Repository::model(
                    "Kim2091/UltraSharp",
                    "920fe218c211f831b43cb30327f203e2b59f5dab",
                ),
                "ONNX/4x-UltraSharp-fp32-opset17.onnx",
            ),
        }
    }
}

impl std::fmt::Display for RestoreModel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.id())
    }
}

/// The tile side every model is fed. DeJPG's export is fixed at 256; the
/// others take any side, and 256 keeps a page's tiles bounded.
const TILE: u32 = 256;
/// How far neighbouring tiles overlap, in input pixels, feathered away.
const OVERLAP: u32 = 32;

/// A loaded chain: one session per step, in chain order.
pub struct Restore {
    steps: Vec<(RestoreModel, Mutex<ort::session::Session>)>,
    /// The execution provider the sessions run on: `DirectML` on a
    /// Windows GPU, `CoreML` on macOS, `CPU` otherwise.
    provider: &'static str,
}

impl Restore {
    /// Downloads (first use) and loads every model of `chain`.
    pub async fn load(chain: &[RestoreModel]) -> Result<Self> {
        ensure!(!chain.is_empty(), "a restore chain needs a model");
        let mut paths = Vec::with_capacity(chain.len());
        for model in chain {
            let (repository, file) = model.source();
            let [path] = repository
                .resolve([file])
                .await
                .with_context(|| format!("failed to download {}", model.id()))?;
            paths.push(path);
        }
        crate::western_ocr::init_runtime()?;
        let mut steps = Vec::with_capacity(chain.len());
        let mut provider = "CPU";
        for (model, path) in chain.iter().zip(paths) {
            let (session, used) =
                session(&path).with_context(|| format!("couldn't load {}", model.id()))?;
            provider = used;
            steps.push((*model, Mutex::new(session)));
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
        report: &mut dyn FnMut(RestoreModel, usize, usize),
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
            report(*model, done, total);
            let mut at = 0;
            current = run_tiled(*model, session, &current, &mut |ran| {
                at = ran;
                report(*model, done + at, total);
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
fn session(path: &std::path::Path) -> Result<(ort::session::Session, &'static str)> {
    #[cfg(any(windows, target_os = "macos"))]
    {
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
            .and_then(|mut builder| {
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
    let session = ort::session::Session::builder()
        .map_err(|error| anyhow::anyhow!("{error}"))?
        .commit_from_file(path)
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    Ok((session, "CPU"))
}

/// One model over a whole picture, tile by tile with feathered overlap.
fn run_tiled(
    model: RestoreModel,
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
fn run_tile(
    model: RestoreModel,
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
    let tensor =
        ort::value::Tensor::from_array(([1usize, 3, side, side], input.into_boxed_slice()))
            .map_err(|error| anyhow::anyhow!("{error}"))?;
    let mut session = session
        .lock()
        .map_err(|_| anyhow::anyhow!("restore session lock poisoned"))?;
    let outputs = session
        .run(ort::inputs![tensor])
        .with_context(|| format!("{} failed", model.id()))?;
    let (shape, data) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|error| anyhow::anyhow!("{error}"))?;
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
    fn a_chain_scales_by_its_models() {
        let scale: u32 = [RestoreModel::Dejpg, RestoreModel::AnimeSharp]
            .iter()
            .map(|model| model.scale())
            .product();
        assert_eq!(scale, 2);
    }
}
