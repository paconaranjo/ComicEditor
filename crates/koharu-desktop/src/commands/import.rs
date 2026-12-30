//! Pages from files: images, ZIP, CBZ, RAR, and CBR archives of them, and PDFs
//! rendered with hayro, in name order; and from the clipboard's image. Each
//! becomes a file of the project and a page made from it, except that a long
//! strip, a webtoon's episode in one image, is cut into pages at its gutters,
//! each showing a region of the one file. The agent's `import` tool adds
//! files and folders as dropping them does.

use std::{
    cell::{Cell, RefCell},
    io::{self, Cursor, Read as _, Write},
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicU64, Ordering},
    },
};

use anyhow::{Context as _, bail};
use fs_err::File;
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use hayro::{
    RenderCache, RenderSettings,
    hayro_interpret::{
        BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
        InterpreterCache, InterpreterSettings, SoftMask, TransformExt as _, font::GlyphRun,
        interpret_page,
    },
    hayro_syntax::Pdf,
    kurbo::{Affine, BezPath, Rect},
    render_into,
    vello_cpu::{
        Pixels, Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit,
        color::palette::css::WHITE, peniko::ImageAlphaType,
    },
};
use image::{
    ExtendedColorType, ImageEncoder as _, ImageFormat, ImageReader, codecs::png::PngEncoder,
};
use koharu_agent::{failed, schema};
use koharu_scene::{Change, EXTENSION, Edit, Hash, Meta, Op, PageId, Session};
use rars::ArchiveReader;
use rayon::prelude::*;
use rig_core::tool::{Tool, ToolContext, ToolExecutionError};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tauri::{State, Window};
use tauri_runtime_cef::CefRuntime;

use super::Result;
use crate::{
    app::App,
    events::{self, ImportWarning},
    profile, strip,
};

/// An image's name, the image as a file of the project, and the regions of
/// it its pages show when it's a long strip.
type Pages = (Option<String>, Vec<u8>, Option<Vec<koharu_scene::Rect>>);

#[derive(Clone, Debug, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImportSource {
    Files,
    /// Every page file directly in a folder.
    Folder,
    /// Files and folders dropped on the window.
    Paths(Vec<PathBuf>),
    /// The clipboard's image; nothing when it holds none.
    Clipboard,
}

/// The page files the file dialog offers.
const EXTENSIONS: [&str; 11] = [
    "png", "jpg", "jpeg", "webp", "avif", "jxl", "zip", "cbz", "rar", "cbr", "pdf",
];

/// PDF points to pixels at 300 DPI, for a page that isn't a scan, which keeps
/// fine lettering and line art. An A4 page is about 33 MiB of RGBA at this
/// scale; each thread renders one page at a time, so its buffer goes before
/// the thread's next.
pub(super) const PDF_SCALE: f32 = 300.0 / 72.0;

/// The most one import reads, however the machine is provisioned: a whole
/// volume is far under every one of these, and what passes them is a
/// decompression bomb or a corrupt header, not a chapter. The interface
/// words the refusal; the message only has to say the import is too large.
const MAX_FILE_BYTES: u64 = 4 << 30;
pub(crate) const MAX_IMAGE_BYTES: u64 = 512 << 20;
const MAX_TOTAL_BYTES: u64 = 8 << 30;
const MAX_PAGES: usize = 10_000;
const MAX_PIXELS: u64 = 250_000_000;

/// The encoded bytes one import has claimed so far, across the files it
/// reads in parallel, against `MAX_TOTAL_BYTES`.
#[derive(Default)]
pub(crate) struct Budget(AtomicU64);

impl Budget {
    pub(crate) fn claim(&self, bytes: u64) -> anyhow::Result<()> {
        if self.0.fetch_add(bytes, Ordering::Relaxed) + bytes > MAX_TOTAL_BYTES {
            bail!(
                "import too large: over {} MiB of pages",
                MAX_TOTAL_BYTES >> 20
            );
        }
        Ok(())
    }
}

/// Refuses `bytes` over `max`, naming what was too large.
fn within(what: &str, bytes: u64, max: u64) -> anyhow::Result<()> {
    if bytes > max {
        bail!(
            "import too large: {what} is {} MiB, over the {} MiB limit",
            bytes >> 20,
            max >> 20
        );
    }
    Ok(())
}

/// Refuses an encoded image over the size or pixel limit, reading only its
/// header for the pixels, before anything decodes it whole.
pub(crate) fn check_image(bytes: &[u8]) -> anyhow::Result<()> {
    within("an image", bytes.len() as u64, MAX_IMAGE_BYTES)?;
    let (width, height) = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()?
        .into_dimensions()?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        bail!("import too large: an image is {width}x{height}, over the {MAX_PIXELS} pixel limit");
    }
    Ok(())
}

/// A file's bytes, refusing one over `max` before and while reading it.
pub(crate) fn read_limited(path: &Path, max: u64) -> anyhow::Result<Vec<u8>> {
    within(
        &path.display().to_string(),
        fs_err::metadata(path)?.len(),
        max,
    )?;
    let mut bytes = Vec::new();
    File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    within(&path.display().to_string(), bytes.len() as u64, max)?;
    Ok(bytes)
}

/// The files an OS leaves in a folder it archives, which aren't pages:
/// macOS's resource forks and Finder settings, and Windows's thumbnail cache
/// and folder settings.
static METADATA: LazyLock<GlobSet> = LazyLock::new(|| {
    let mut set = GlobSetBuilder::new();
    for pattern in [
        "**/__MACOSX/**",
        "**/._*",
        "**/.DS_Store",
        "**/Thumbs.db",
        "**/desktop.ini",
    ] {
        set.add(
            GlobBuilder::new(pattern)
                .case_insensitive(true)
                .literal_separator(true)
                .build()
                .expect("the patterns are globs"),
        );
    }
    set.build().expect("the patterns are globs")
});

/// Whether a file or an archive member's name is an image a page can be.
pub(crate) fn raster(name: &Path) -> bool {
    matches!(
        ImageFormat::from_path(name),
        Ok(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Avif)
    )
    // `image` has no format for JPEG XL: its decoder is a hook.
    || name.extension().is_some_and(|e| e.eq_ignore_ascii_case("jxl"))
}

/// An image's name, its file's without the extension, when it has one, and
/// its encoded bytes.
type NamedImage = (Option<String>, Vec<u8>);

/// Reads a page file's pages: their images, encoded, in order.
pub(crate) type Reader = fn(&Path, &Budget) -> anyhow::Result<Vec<NamedImage>>;

/// An archive's images by member name.
type Members = Vec<(String, Vec<u8>)>;

/// The name a page made from the file at `path` takes.
fn stem(path: &Path) -> Option<String> {
    Some(path.file_stem()?.to_string_lossy().into_owned())
}

/// How a page file's pages are read, or `None` when it holds none.
pub(crate) fn reader(path: &Path) -> Option<Reader> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "zip" | "cbz" => Some(extract_zip),
        "rar" | "cbr" => Some(extract_rar),
        "pdf" => Some(render_pdf),
        _ if raster(path) => Some(|path, budget| {
            let bytes = read_limited(path, MAX_IMAGE_BYTES)?;
            budget.claim(bytes.len() as u64)?;
            Ok(vec![(stem(path), bytes)])
        }),
        _ => None,
    }
}

/// A reference edition as picked: where it lives, a fingerprint of what
/// was there, and its pages' names in order. Nothing is read into the
/// project; the reference stays linked where it is.
#[derive(Clone, Debug, Serialize, Type)]
pub struct ReferenceSource {
    pub path: String,
    pub fingerprint: String,
    pub pages: Vec<String>,
    /// That the reference is a ComicEditor project, whose blocks are
    /// reused as they stand instead of being detected and recognized.
    pub project: bool,
}

/// Whether `path` names a ComicEditor project file.
pub(crate) fn is_project(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(EXTENSION))
}

/// Picks a reference edition — one file (a ComicEditor project, an
/// archive, a PDF, or an image) or a folder of images — and answers its
/// page names in order, without
/// importing anything. Nothing when the pick was canceled.
#[tauri::command]
#[specta::specta]
pub async fn pick_reference(
    window: Window<CefRuntime>,
    folder: bool,
) -> Result<Option<ReferenceSource>> {
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let picked = if folder {
        dialog.pick_folder().await.map(|f| f.path().to_owned())
    } else {
        let extensions = EXTENSIONS
            .iter()
            .copied()
            .chain([EXTENSION])
            .map(|e| match cfg!(target_os = "linux") {
                true => String::from_iter(e.chars().map(|c| format!("[{c}{}]", c.to_uppercase()))),
                false => e.to_owned(),
            })
            .collect::<Vec<_>>();
        dialog
            .add_filter("Pages", &extensions)
            .pick_file()
            .await
            .map(|f| f.path().to_owned())
    };
    let Some(path) = picked else {
        return Ok(None);
    };
    Ok(Some(
        tokio::task::spawn_blocking(move || describe_reference(&path)).await??,
    ))
}

/// The page names of the reference at `path`, in order, and a fingerprint
/// of its size and newest change, so a reference that moved or changed
/// can be told from the one that was picked.
fn describe_reference(path: &Path) -> anyhow::Result<ReferenceSource> {
    let fingerprint = |count: usize, bytes: u64, newest: u64| format!("{count}:{bytes}:{newest}");
    let stamp = |path: &Path| -> (u64, u64) {
        let Ok(meta) = fs_err::metadata(path) else {
            return (0, 0);
        };
        let newest = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs());
        (meta.len(), newest)
    };
    let project = !path.is_dir() && is_project(path);
    let (pages, bytes, newest) = if project {
        let (bytes, newest) = stamp(path);
        let session = Session::open_read_only(path, Meta::default())
            .with_context(|| format!("{} isn't a readable project", path.display()))?;
        let names = session
            .project()
            .pages()
            .enumerate()
            .map(|(index, page)| {
                page.name
                    .clone()
                    .unwrap_or_else(|| format!("{:03}", index + 1))
            })
            .collect();
        (names, bytes, newest)
    } else if path.is_dir() {
        let mut files: Vec<PathBuf> = fs_err::read_dir(path)?
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|file| file.is_file() && raster(file))
            .collect();
        alphanumeric_sort::sort_path_slice(&mut files);
        let (mut bytes, mut newest) = (0u64, 0u64);
        for file in &files {
            let (len, at) = stamp(file);
            bytes += len;
            newest = newest.max(at);
        }
        let names = files
            .iter()
            .map(|file| stem(file).unwrap_or_default())
            .collect();
        (names, bytes, newest)
    } else {
        let (bytes, newest) = stamp(path);
        let names = match path
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("zip" | "cbz") => {
                let mut archive = zip::ZipArchive::new(File::open(path)?)
                    .with_context(|| format!("failed to read the archive {}", path.display()))?;
                let mut names = Vec::new();
                for index in 0..archive.len() {
                    let member = archive.by_index(index)?;
                    let name = member.name().map(|n| n.into_owned()).unwrap_or_default();
                    if !member.is_dir() && raster(Path::new(&name)) && !METADATA.is_match(&name) {
                        names.push(name);
                    }
                }
                alphanumeric_sort::sort_slice_by_str_key(&mut names, |name| name);
                names
                    .iter()
                    .map(|name| {
                        stem(Path::new(
                            name.rsplit(['/', '\\']).next().unwrap_or_default(),
                        ))
                        .unwrap_or_default()
                    })
                    .collect()
            }
            Some("rar" | "cbr") => {
                let archive = ArchiveReader::read_path(path)
                    .with_context(|| format!("failed to open the archive {}", path.display()))?;
                let names = Rc::new(RefCell::new(Vec::new()));
                let found = Rc::clone(&names);
                archive.extract_to(None, |entry| {
                    let name = entry.name_lossy();
                    if !entry.is_directory && raster(Path::new(&name)) && !METADATA.is_match(&name)
                    {
                        found.borrow_mut().push(name);
                    }
                    Ok(Box::new(io::sink()))
                })?;
                let mut names = names.take();
                alphanumeric_sort::sort_slice_by_str_key(&mut names, |name| name);
                names
                    .iter()
                    .map(|name| {
                        stem(Path::new(
                            name.rsplit(['/', '\\']).next().unwrap_or_default(),
                        ))
                        .unwrap_or_default()
                    })
                    .collect()
            }
            Some("pdf") => {
                let pdf = Pdf::new(read_limited(path, MAX_FILE_BYTES)?).map_err(|error| {
                    anyhow::anyhow!("failed to parse {}: {error:?}", path.display())
                })?;
                let file = stem(path).unwrap_or_default();
                let digits = pdf.pages().len().to_string().len().max(3);
                (1..=pdf.pages().len())
                    .map(|page| format!("{file}-{page:0digits$}"))
                    .collect()
            }
            _ if raster(path) => vec![stem(path).unwrap_or_default()],
            _ => bail!("{} isn't an image, an archive, or a PDF", path.display()),
        };
        (names, bytes, newest)
    };
    if pages.is_empty() {
        bail!("{} holds no pages", path.display());
    }
    if pages.len() > MAX_PAGES {
        bail!("{} holds over {MAX_PAGES} pages", path.display());
    }
    Ok(ReferenceSource {
        fingerprint: fingerprint(pages.len(), bytes, newest),
        path: path.to_string_lossy().into_owned(),
        pages,
        project,
    })
}

/// Adds pages after the project's last: from picked or dropped files and
/// folders, in name order, numbers by value, and an archive's or a PDF's own
/// pages in theirs; or from the clipboard's image. Gives back the first page
/// added, if any.
#[tauri::command]
#[specta::specta]
pub async fn import(
    app: State<'_, Arc<App>>,
    window: Window<CefRuntime>,
    source: ImportSource,
) -> Result<Option<PageId>> {
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let picked: Vec<PathBuf> = match source {
        ImportSource::Files => {
            // rfd's `*.jpg` globs are case-sensitive on Linux; GTK makes them `*.[jJ][pP][gG]` too.
            let extensions = EXTENSIONS.map(|e| match cfg!(target_os = "linux") {
                true => String::from_iter(e.chars().map(|c| format!("[{c}{}]", c.to_uppercase()))),
                false => e.to_owned(),
            });
            match dialog.add_filter("Pages", &extensions).pick_files().await {
                Some(files) => files.iter().map(|file| file.path().to_owned()).collect(),
                None => return Ok(None),
            }
        }
        ImportSource::Folder => match dialog.pick_folder().await {
            Some(folder) => vec![folder.path().to_owned()],
            None => return Ok(None),
        },
        ImportSource::Paths(paths) => paths,
        ImportSource::Clipboard => {
            let app = Arc::clone(&app);
            return Ok(tokio::task::spawn_blocking(move || add(&app, pasted()?)).await??);
        }
    };
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || from_paths(&app, picked)).await??)
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ImportArgs {
    /// Files and folders on this machine, as absolute paths.
    paths: Vec<PathBuf>,
}

/// The agent's `import`: files and folders, as dropping them on the window.
pub(crate) struct Import;

impl Tool for Import {
    const NAME: &'static str = "import";
    type Args = ImportArgs;
    type Output = Change;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Add the pages of files and folders on this machine after the project's last page, as \
         one undo step, as the editor's import does: PNG, JPEG, WebP, AVIF, and JPEG XL images, \
         ZIP, CBZ, RAR, and CBR archives of them, PDFs, and the page files directly in a folder, in name order. \
         A long strip is cut into pages at its gutters. Answers what changed."
            .to_owned()
    }

    fn parameters(&self) -> Value {
        schema::<ImportArgs>()
    }

    async fn call(
        &self,
        context: &mut ToolContext,
        args: ImportArgs,
    ) -> std::result::Result<Change, Self::Error> {
        let tools = koharu_agent::project(context)?;
        // On a blocking thread, an import already reading finishes even when
        // the call is dropped, and it adds its pages whole or not at all.
        tokio::task::spawn_blocking(move || {
            if let Some(path) = args.paths.iter().find(|path| !path.is_absolute()) {
                return Err(failed(format!("{} isn't an absolute path", path.display())));
            }
            let pages = read_paths(args.paths).map_err(|error| failed(format!("{error:#}")))?;
            if pages.is_empty() {
                return Err(failed("there are no pages to import"));
            }
            let mut session = tools.session().lock();
            let start = session.project().pages().count();
            session.apply(adding(start, pages)).map_err(failed)
        })
        .await
        .map_err(failed)?
    }
}

/// Adds the pages of files and folders, as `import` does.
pub(crate) fn from_paths(app: &App, picked: Vec<PathBuf>) -> anyhow::Result<Option<PageId>> {
    warn_if_large(app, &picked);
    add(app, read_paths(picked)?)
}

/// Tells the interface when the picked files are large for the memory free
/// now: reading them holds the pages encoded, their extraction, and the
/// parallel decodes at once, a few times the files' own size. It only
/// warns; the fixed limits in `read_paths` are what refuse.
fn warn_if_large(app: &App, picked: &[PathBuf]) {
    let input: u64 = picked
        .iter()
        .filter_map(|path| page_files(path.clone()).ok())
        .flatten()
        .filter_map(|path| fs_err::metadata(path).ok())
        .map(|metadata| metadata.len())
        .sum();
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    let available = system.available_memory();
    let needed = input.saturating_mul(4);
    if available > 0 && needed > available {
        app.emit(
            events::IMPORT_WARNING,
            ImportWarning {
                needed_mb: u32::try_from(needed >> 20).unwrap_or(u32::MAX),
                available_mb: u32::try_from(available >> 20).unwrap_or(u32::MAX),
            },
        );
    }
}

/// The pages of files and folders, in name order.
fn read_paths(picked: Vec<PathBuf>) -> anyhow::Result<Vec<Pages>> {
    let mut paths = picked
        .into_iter()
        .map(page_files)
        .collect::<io::Result<Vec<_>>>()?
        .concat();
    // Pages copied from a Mac keep a `._` file beside each, which isn't one.
    paths.retain(|path| path.file_name().is_none_or(|name| !METADATA.is_match(name)));
    // By the whole path, so two folders' pages don't interleave.
    alphanumeric_sort::sort_path_slice(&mut paths);
    if paths.len() > MAX_PAGES {
        bail!(
            "import too large: {} files, over the {MAX_PAGES} page limit",
            paths.len()
        );
    }
    let mut input = 0u64;
    for path in &paths {
        let len = fs_err::metadata(path)?.len();
        within(&path.display().to_string(), len, MAX_FILE_BYTES)?;
        input += len;
    }
    within("the import", input, MAX_TOTAL_BYTES)?;
    let budget = Budget::default();
    let pages: Vec<Pages> = paths
        .into_par_iter()
        .map(|path| {
            let read = reader(&path).with_context(|| {
                format!("{} isn't an image, an archive, or a PDF", path.display())
            })?;
            let mut pages = Vec::new();
            for (name, image) in read(&path, &budget)? {
                check_image(&image)?;
                let image = profile::to_srgb(image)?;
                let regions = strip::regions(&image)?;
                pages.push((name, image, regions));
            }
            anyhow::Ok(pages)
        })
        .collect::<anyhow::Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect();
    let count: usize = pages
        .iter()
        .map(|(_, _, regions)| regions.as_ref().map_or(1, Vec::len))
        .sum();
    if count > MAX_PAGES {
        bail!("import too large: {count} pages, over the {MAX_PAGES} page limit");
    }
    Ok(pages)
}

/// A file itself, or the page files directly in a folder.
fn page_files(path: PathBuf) -> io::Result<Vec<PathBuf>> {
    if !path.is_dir() {
        return Ok(vec![path]);
    }
    Ok(fs_err::read_dir(path)?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.is_file() && reader(path).is_some())
        .collect())
}

/// Adds `pages` after the project's last, and gives back the first; nothing
/// when there are none.
fn add(app: &App, pages: Vec<Pages>) -> anyhow::Result<Option<PageId>> {
    if pages.is_empty() {
        return Ok(None);
    }
    let session = app.session()?;
    let start = session.lock().project().pages().count();
    app.edit(adding(start, pages))?;
    let project = session.lock().project();
    Ok(project.pages().nth(start).map(|page| page.id))
}

/// The edit adding each image as a file, and a page of it or of each
/// region of it, from `index` on, as one undo step.
fn adding(mut index: usize, pages: Vec<Pages>) -> Edit {
    let mut ops = Vec::new();
    for (name, bytes, regions) in pages {
        let background = Some(Hash::of(&bytes));
        ops.push(Op::AddFile { bytes });
        let regions = match regions {
            None => vec![None],
            Some(regions) => regions.into_iter().map(Some).collect(),
        };
        for region in regions {
            ops.push(Op::AddPage {
                id: None,
                index,
                size: None,
                background,
                region,
                name: name.clone(),
            });
            index += 1;
        }
    }
    Edit {
        label: "import".to_owned(),
        ops,
    }
}

/// The clipboard's image as PNG, and the regions of it its pages show; none
/// when it holds no image.
fn pasted() -> anyhow::Result<Vec<Pages>> {
    let image = match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_image()) {
        Ok(image) => image,
        Err(arboard::Error::ContentNotAvailable) => return Ok(Vec::new()),
        Err(error) => return Err(error).context("failed to read the clipboard"),
    };
    if (image.width as u64) * (image.height as u64) > MAX_PIXELS {
        bail!("import too large: the clipboard image is over the {MAX_PIXELS} pixel limit");
    }
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(
            &image.bytes,
            u32::try_from(image.width)?,
            u32::try_from(image.height)?,
            ExtendedColorType::Rgba8,
        )
        .context("failed to encode the clipboard's image")?;
    let regions = strip::regions(&png)?;
    Ok(vec![(None, png, regions)])
}

/// An archive's images in name order, numbers by value.
fn in_name_order(path: &Path, mut images: Members) -> anyhow::Result<Vec<NamedImage>> {
    if images.is_empty() {
        bail!("{} holds no images", path.display());
    }
    alphanumeric_sort::sort_slice_by_str_key(&mut images, |(name, _)| name);
    Ok(images
        .into_iter()
        // A member's name holds the folders it's in, by either slash.
        .map(|(member, bytes)| {
            let file = member.rsplit(['/', '\\']).next().unwrap_or_default();
            (stem(Path::new(file)), bytes)
        })
        .collect())
}

/// A ZIP or CBZ archive's images.
fn extract_zip(path: &Path, budget: &Budget) -> anyhow::Result<Vec<NamedImage>> {
    let mut archive = zip::ZipArchive::new(File::open(path)?)
        .with_context(|| format!("failed to read the archive {}", path.display()))?;
    let mut images = Vec::new();
    for index in 0..archive.len() {
        let member = archive
            .by_index(index)
            .with_context(|| format!("failed to read member {index} of {}", path.display()))?;
        if member.is_dir() {
            continue;
        }
        let name = member
            .name()
            .with_context(|| format!("failed to read member {index}'s name in {}", path.display()))?
            .into_owned();
        if !raster(Path::new(&name)) || METADATA.is_match(&name) {
            continue;
        }
        if images.len() >= MAX_PAGES {
            bail!(
                "import too large: {} holds over {MAX_PAGES} images",
                path.display()
            );
        }
        within(&name, member.size(), MAX_IMAGE_BYTES)?;
        budget.claim(member.size())?;
        let mut bytes = Vec::new();
        member
            .take(MAX_IMAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .with_context(|| format!("failed to read {name:?} in {}", path.display()))?;
        within(&name, bytes.len() as u64, MAX_IMAGE_BYTES)?;
        images.push((name, bytes));
    }
    in_name_order(path, images)
}

/// Writes into the RAR member opened last, which is the one being extracted:
/// `extract_to` writes each member whole before it opens the next.
struct LastMember {
    images: Rc<RefCell<Members>>,
    /// The extracted bytes written so far, against `MAX_TOTAL_BYTES`.
    total: Rc<Cell<u64>>,
}

impl Write for LastMember {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let total = self.total.get() + buffer.len() as u64;
        let mut images = self.images.borrow_mut();
        let member = images
            .last_mut()
            .expect("a member is opened before it's written");
        if (member.1.len() + buffer.len()) as u64 > MAX_IMAGE_BYTES || total > MAX_TOTAL_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "import too large: a member is over the size limit",
            ));
        }
        self.total.set(total);
        member.1.extend_from_slice(buffer);
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A RAR or CBR archive's images.
fn extract_rar(path: &Path, budget: &Budget) -> anyhow::Result<Vec<NamedImage>> {
    let archive = ArchiveReader::read_path(path)
        .with_context(|| format!("failed to open the archive {}", path.display()))?;
    let images = Rc::new(RefCell::new(Vec::new()));
    let total = Rc::new(Cell::new(0u64));
    archive
        .extract_to(None, |entry| {
            let name = entry.name_lossy();
            let member = Path::new(&name);
            if entry.is_directory || !raster(member) || METADATA.is_match(member) {
                return Ok(Box::new(io::sink()));
            }
            if images.borrow().len() >= MAX_PAGES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "import too large: over the page limit",
                )
                .into());
            }
            images.borrow_mut().push((name, Vec::new()));
            Ok(Box::new(LastMember {
                images: Rc::clone(&images),
                total: Rc::clone(&total),
            }))
        })
        .with_context(|| format!("failed to extract {}", path.display()))?;
    budget.claim(total.get())?;
    in_name_order(path, images.take())
}

/// What a page draws, to tell a scan's: the pixels per point of the finest
/// image that covers it, and whether it draws anything else.
struct Scan {
    /// The page's width and height in points.
    size: (f64, f64),
    scale: Option<(f64, f64)>,
    /// A path, visible text, or an image that leaves part of the page bare.
    /// A scan's OCR text is invisible.
    other: bool,
}

impl<'a> Device<'a> for Scan {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {
        self.other = true;
    }

    fn push_clip_path(&mut self, _: &ClipPath) {}

    fn push_transparency_group(
        &mut self,
        _: f32,
        _: Option<SoftMask<'a>>,
        _: BlendMode,
        _: bool,
        _: bool,
    ) {
    }

    fn draw_glyph_run(&mut self, _: &GlyphRun<'_, 'a>, _: DrawProps<'a>, mode: &DrawMode) {
        self.other |= !matches!(mode, DrawMode::Invisible);
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        // The transform is from the image's pixels. Upright or turned a
        // quarter, they run along the page's axes.
        let scale = match props.transform.as_coeffs() {
            [a, 0.0, 0.0, d, _, _] => (1.0 / a.abs(), 1.0 / d.abs()),
            [0.0, b, c, 0.0, _, _] => (1.0 / c.abs(), 1.0 / b.abs()),
            _ => {
                self.other = true;
                return;
            }
        };
        // To within one of its pixels at each edge.
        let (width, height) = (f64::from(image.width()), f64::from(image.height()));
        let bounds = props
            .transform
            .transform_rect_bbox(Rect::new(0.0, 0.0, width, height));
        let covers = bounds.x0 * scale.0 <= 1.0
            && bounds.y0 * scale.1 <= 1.0
            && (self.size.0 - bounds.x1) * scale.0 <= 1.0
            && (self.size.1 - bounds.y1) * scale.1 <= 1.0;
        if !covers {
            self.other = true;
            return;
        }
        self.scale = Some(
            self.scale
                .map_or(scale, |(x, y)| (x.max(scale.0), y.max(scale.1))),
        );
    }

    fn pop_clip(&mut self) {}

    fn pop_transparency_group(&mut self) {}
}

/// A PDF's pages, each rendered with hayro, in parallel. A page that draws
/// nothing but images that cover it, as a scan's does, comes in at its finest
/// image's own pixels, as Acrobat's Export All Images gives it; any other at
/// `PDF_SCALE`. hayro's caches aren't thread-safe, so each thread keeps its
/// own. A page's name is the file's and its number.
fn render_pdf(path: &Path, budget: &Budget) -> anyhow::Result<Vec<NamedImage>> {
    let pdf = Pdf::new(read_limited(path, MAX_FILE_BYTES)?)
        .map_err(|error| anyhow::anyhow!("failed to parse {}: {error:?}", path.display()))?;
    let pages = pdf.pages();
    if pages.is_empty() {
        bail!("{} has no pages", path.display());
    }
    if pages.len() > MAX_PAGES {
        bail!(
            "import too large: {} has {} pages, over the {MAX_PAGES} page limit",
            path.display(),
            pages.len()
        );
    }
    let file = stem(path);
    let digits = pages.len().to_string().len().max(3);
    pages
        .par_iter()
        .enumerate()
        .map_init(
            || (RenderCache::new(), InterpreterCache::new()),
            |(cache, scans), (index, page)| {
                let (width, height) = page.render_dimensions();
                let (width, height) = (f64::from(width), f64::from(height));
                let initial = page.initial_transform(true).to_kurbo();
                let mut scan = Scan {
                    size: (width, height),
                    scale: None,
                    other: false,
                };
                interpret_page(
                    page,
                    &mut Context::new(
                        initial,
                        Rect::new(0.0, 0.0, width, height),
                        scans,
                        page.xref(),
                        InterpreterSettings::default(),
                    ),
                    &mut scan,
                );
                let (x_scale, y_scale) = scan
                    .scale
                    .filter(|_| !scan.other)
                    .unwrap_or((f64::from(PDF_SCALE), f64::from(PDF_SCALE)));
                let (rendered_width, rendered_height) = (
                    (width * x_scale).round().max(1.0),
                    (height * y_scale).round().max(1.0),
                );
                if rendered_width > f64::from(u16::MAX)
                    || rendered_height > f64::from(u16::MAX)
                    || rendered_width * rendered_height > MAX_PIXELS as f64
                {
                    bail!(
                        "import too large: page {} of {} renders over the {MAX_PIXELS} pixel limit",
                        index + 1,
                        path.display()
                    );
                }
                // As `hayro::render`, but rounding the size where it truncates, so
                // a scan's page keeps its last row and column of pixels.
                let mut context = RenderContext::new(rendered_width as u16, rendered_height as u16);
                render_into(
                    page,
                    cache,
                    &InterpreterSettings::default(),
                    &RenderSettings::default(),
                    &mut context,
                    Affine::scale_non_uniform(x_scale, y_scale) * initial,
                );
                context.flush();
                let mut rendered = Pixmap::new(context.width(), context.height());
                context.render_with(
                    &mut rendered,
                    &mut Resources::default(),
                    RasterizerSettings {
                        target_init: TargetInit::Clear(WHITE),
                        ..Default::default()
                    },
                );
                let (width, height) = (rendered.width().into(), rendered.height().into());
                let (pixels, color) = match rendered.try_take_rgb8(ImageAlphaType::Alpha) {
                    Pixels::Rgb8(pixels) => (pixels, ExtendedColorType::Rgb8),
                    Pixels::Rgba8(pixels) => (pixels, ExtendedColorType::Rgba8),
                };
                let mut png = Vec::new();
                PngEncoder::new(&mut png)
                    .write_image(&pixels, width, height, color)
                    .with_context(|| {
                        format!("failed to encode page {} of {}", index + 1, path.display())
                    })?;
                within("a rendered page", png.len() as u64, MAX_IMAGE_BYTES)?;
                budget.claim(png.len() as u64)?;
                let name = file
                    .as_ref()
                    .map(|file| format!("{file}-{:0digits$}", index + 1));
                Ok((name, png))
            },
        )
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_budget_refuses_past_the_total() {
        let budget = Budget::default();
        budget.claim(MAX_TOTAL_BYTES).unwrap();
        assert!(budget.claim(1).is_err());
    }

    #[test]
    fn a_normal_volume_is_within_every_limit() {
        within("a volume", 300 << 20, MAX_FILE_BYTES).unwrap();
        within("a page", 20 << 20, MAX_IMAGE_BYTES).unwrap();
        assert!(within("a bomb", MAX_IMAGE_BYTES + 1, MAX_IMAGE_BYTES).is_err());
    }
}
