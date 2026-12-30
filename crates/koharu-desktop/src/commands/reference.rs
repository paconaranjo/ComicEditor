//! A linked reference edition against the work pages: previews of both
//! sides, an automatic alignment proposal, and the reference page's
//! texts read for transfer. A proposal is only stored once the
//! interface confirms it, as the reference corners' landing places in
//! the project meta; passing the texts is `transfer`'s.

use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context as _, ensure};
use image::{DynamicImage, GrayImage};
use koharu_pipeline::{Event, Outcome, Request, Stage, Target};
use koharu_scene::{
    Content, Edit, Hash, Layer, Meta, Op, PageId, Project, Ref, Reference, Role, Session, Text,
    Uuid,
};
use parking_lot::Mutex;
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::{
    Bytes, Result,
    import::{Budget, MAX_IMAGE_BYTES, check_image, is_project, raster, read_limited, reader},
    transfer::background_drag,
};
use crate::{app::App, profile};

/// How tall an alignment preview is at most, in pixels.
const PREVIEW_HEIGHT: u32 = 1024;
/// The longest side the automatic proposal works at: enough to judge
/// panels and line art, small enough to search quickly.
const SEARCH_SIDE: u32 = 256;

/// An automatic alignment proposal: where the reference page's corners
/// land on the work page, in work-page fractions, and how much the
/// drawing agrees there, 0–100.
#[derive(Clone, Debug, Serialize, Type)]
pub struct AlignmentProposal {
    pub corners: [[f64; 2]; 4],
    pub confidence: f64,
}

/// The linked reference's page `index` as WebP, for the alignment
/// preview. Only the project's own linked reference can be read.
#[tauri::command]
#[specta::specta]
pub async fn get_reference_page(app: State<'_, Arc<App>>, index: usize) -> Result<Bytes> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        let image = reference_image(&app, index)?;
        preview(&image).map(Bytes)
    })
    .await??)
}

/// The work page's background alone as WebP — no clean-up, no
/// translation — so alignment judges the printed drawing.
#[tauri::command]
#[specta::specta]
pub async fn get_page_background_preview(app: State<'_, Arc<App>>, page: PageId) -> Result<Bytes> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        let image = work_image(&app, page)?;
        preview(&image).map(Bytes)
    })
    .await??)
}

/// Proposes an alignment of reference page `index` onto work `page`:
/// a similarity transform (shift, uniform scale, turn) searched over
/// the ink of both pages, seeded by their ink bounding boxes. The
/// lettering differs between editions, so the score weighs the whole
/// drawing; balloons are mostly blank and move it little.
#[tauri::command]
#[specta::specta]
pub async fn align_reference(
    app: State<'_, Arc<App>>,
    page: PageId,
    index: usize,
) -> Result<AlignmentProposal> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        let work = work_image(&app, page)?;
        let reference = reference_image(&app, index)?;
        Ok::<_, anyhow::Error>(propose(&work, &reference))
    })
    .await??)
}

/// The work page's background image, decoded and cropped to the page.
fn work_image(app: &App, page: PageId) -> anyhow::Result<DynamicImage> {
    let session = app.session()?;
    let (background, bytes) = {
        let session = session.lock();
        let project = session.project();
        let background = project
            .page(page)?
            .background
            .context("the page has no background")?;
        let bytes = session.file(&background.file)?;
        (background, bytes)
    };
    Ok(background.crop(&image::load_from_memory(&bytes)?))
}

/// The reference the open project links, as its meta holds it.
pub(crate) fn linked_reference(app: &App) -> anyhow::Result<Reference> {
    let session = app.session()?;
    let session = session.lock();
    session
        .project()
        .meta()
        .reference
        .clone()
        .context("the project has no reference")
}

/// The linked reference's page `index`, decoded. The source comes from
/// the project meta, never from the caller, so this reads only the
/// edition the user linked. A project reference is opened read only
/// and its page's background is what shows.
pub(crate) fn reference_image(app: &App, index: usize) -> anyhow::Result<DynamicImage> {
    let source = linked_reference(app)?.source;
    let path = Path::new(&source);
    if is_project(path) {
        let session = Session::open_read_only(path, Meta::default())?;
        return project_page_image(&session, index);
    }
    let bytes = reference_bytes(path, index)?;
    check_image(&bytes)?;
    let bytes = profile::to_srgb(bytes)?;
    Ok(image::load_from_memory(&bytes)?)
}

/// A project reference's page `index` background, decoded and cropped
/// to the page, as the work side's is.
fn project_page_image(session: &Session, index: usize) -> anyhow::Result<DynamicImage> {
    let project = session.project();
    let page = project
        .pages()
        .nth(index)
        .with_context(|| format!("the reference has no page {}", index + 1))?;
    let background = page
        .background
        .context("the reference page has no background")?;
    let bytes = session.file(&background.file)?;
    check_image(&bytes)?;
    let bytes = profile::to_srgb(bytes)?;
    Ok(background.crop(&image::load_from_memory(&bytes)?))
}

/// The encoded image of an image reference's page `index`: a folder's
/// file in name order, or an archive's or PDF's page in theirs.
fn reference_bytes(path: &Path, index: usize) -> anyhow::Result<Vec<u8>> {
    if path.is_dir() {
        let mut files: Vec<PathBuf> = fs_err::read_dir(path)?
            .filter_map(|entry| Some(entry.ok()?.path()))
            .filter(|file| file.is_file() && raster(file))
            .collect();
        alphanumeric_sort::sort_path_slice(&mut files);
        let file = files
            .get(index)
            .with_context(|| format!("the reference has no page {}", index + 1))?;
        read_limited(file, MAX_IMAGE_BYTES)
    } else {
        let read = reader(path)
            .with_context(|| format!("{} isn't an image, an archive, or a PDF", path.display()))?;
        let budget = Budget::default();
        let pages = read(path, &budget)?;
        Ok(pages
            .into_iter()
            .nth(index)
            .with_context(|| format!("the reference has no page {}", index + 1))?
            .1)
    }
}

/// One text of a reference page, as transfer offers it: the lettering
/// itself, the original it was translated from when the reference
/// project kept it, what kind of text it is, and where it sits on the
/// reference page, in its pixels.
#[derive(Clone, Debug, Serialize, Type)]
pub struct ReferenceBlock {
    pub key: String,
    pub text: String,
    pub source_text: String,
    pub role: Role,
    pub bounds: [f64; 4],
    /// That the lettering sits over art or a gradient, so pixels taken
    /// from it may drag background along.
    pub background_drag: bool,
}

/// A reference page's texts, with the page's size the bounds are in.
/// `from_project` says the blocks were the reference project's own;
/// otherwise detection and recognition read them off the image.
#[derive(Clone, Debug, Serialize, Type)]
pub struct ReferenceBlocks {
    pub width: u32,
    pub height: u32,
    pub from_project: bool,
    pub blocks: Vec<ReferenceBlock>,
}

/// Reads reference page `index`'s texts for transfer. A project
/// reference's blocks are reused as they stand; an image reference is
/// detected and recognized first, with the same stages the work pages
/// get, on a throwaway project holding that page alone, so nothing of
/// the reading lands in the open project.
#[tauri::command]
#[specta::specta]
pub async fn read_reference_blocks(
    app: State<'_, Arc<App>>,
    index: usize,
) -> Result<ReferenceBlocks> {
    let app = Arc::clone(&app);
    let source = linked_reference(&app)?.source;
    let path = PathBuf::from(&source);
    if is_project(&path) {
        return Ok(tokio::task::spawn_blocking(move || {
            let session = Session::open_read_only(&path, Meta::default())?;
            let image = project_page_image(&session, index)?;
            Ok::<_, anyhow::Error>(blocks_of(&session.project(), index, &image, true))
        })
        .await??);
    }
    // The page alone in a throwaway project, which the stages read as
    // they read any page; the run's events reach the interface as any
    // run's do, so stopping processing stops this too.
    let (session, page, folder, image) = tokio::task::spawn_blocking(move || {
        let bytes = reference_bytes(&path, index)?;
        check_image(&bytes)?;
        let bytes = profile::to_srgb(bytes)?;
        let image = image::load_from_memory(&bytes)?;
        let folder = std::env::temp_dir().join(format!("comiceditor-reference-{}", Uuid::now_v7()));
        fs_err::create_dir_all(&folder)?;
        let file = folder.join("reference.khr");
        let mut session = Session::create(&file, Meta::default())?;
        let page = PageId(Uuid::now_v7());
        let background = Hash::of(&bytes);
        session.apply(Edit {
            label: "import".to_owned(),
            ops: vec![
                Op::AddFile { bytes },
                Op::AddPage {
                    id: Some(Ref::from(page)),
                    index: 0,
                    size: None,
                    background: Some(background),
                    region: None,
                    name: None,
                },
            ],
        })?;
        Ok::<_, anyhow::Error>((Arc::new(Mutex::new(session)), page, folder, image))
    })
    .await??;
    let outcome = match app.pipeline.run(
        Arc::clone(&session),
        Request {
            target: Target::Pages(vec![page]),
            stages: BTreeSet::from([Stage::Detect, Stage::Recognize]),
            config: None,
        },
    ) {
        Ok(run) => loop {
            match app.pipeline.history(run, Duration::from_secs(30)).await {
                Ok(events) => match events.iter().find_map(|event| match event {
                    Event::Ended { outcome, .. } => Some(outcome.clone()),
                    _ => None,
                }) {
                    Some(outcome) => break Ok(outcome),
                    None => continue,
                },
                Err(error) => break Err(error),
            }
        },
        Err(error) => Err(error),
    };
    // The throwaway project goes whatever the run did.
    let read = tokio::task::spawn_blocking(move || {
        let blocks = blocks_of(&session.lock().project(), 0, &image, false);
        drop(session);
        let _ = fs_err::remove_dir_all(&folder);
        blocks
    })
    .await?;
    match outcome? {
        Outcome::Done => Ok(read),
        Outcome::Failed { reason, .. } => Err(anyhow::anyhow!(reason).into()),
        Outcome::Stopped => Err(anyhow::anyhow!("the reading was stopped").into()),
    }
}

/// The texts of `project`'s page `index` that show, in reading order:
/// each block's translation, or its source where it has none, and each
/// text layer. On a recognized page the source is the lettering, so
/// `source_text` stays empty; on a project page it carries the
/// original the translation came from.
fn blocks_of(
    project: &Project,
    index: usize,
    image: &DynamicImage,
    from_project: bool,
) -> ReferenceBlocks {
    let mut blocks = Vec::new();
    if let Some(page) = project.pages().nth(index) {
        fn walk(
            layers: &[Layer],
            image: &DynamicImage,
            from_project: bool,
            blocks: &mut Vec<ReferenceBlock>,
        ) {
            for layer in layers.iter().filter(|layer| layer.visible) {
                match &layer.content {
                    Content::Block(block) => {
                        let translated = block
                            .translation
                            .as_ref()
                            .filter(|text| !text.content.text().trim().is_empty());
                        let (text, source_text) = match (translated, from_project) {
                            (Some(text), true) => (text, block.source.content.text()),
                            (Some(text), false) => (text, String::new()),
                            (None, _) => (&block.source, String::new()),
                        };
                        push_block(blocks, layer, text, source_text, block.role, image);
                    }
                    Content::Text(text) => {
                        push_block(blocks, layer, text, String::new(), Role::Text, image);
                    }
                    _ => {}
                }
                walk(&layer.children, image, from_project, blocks);
            }
        }
        walk(&page.layers, image, from_project, &mut blocks);
    }
    ReferenceBlocks {
        width: image.width(),
        height: image.height(),
        from_project,
        blocks,
    }
}

fn push_block(
    blocks: &mut Vec<ReferenceBlock>,
    layer: &Layer,
    text: &Text,
    source_text: String,
    role: Role,
    image: &DynamicImage,
) {
    let words = text.content.text();
    if words.trim().is_empty() {
        return;
    }
    let bounds = text_bounds(text);
    blocks.push(ReferenceBlock {
        key: layer.id.to_string(),
        text: words,
        source_text,
        role,
        bounds,
        background_drag: background_drag(image, bounds),
    });
}

/// Where a text sits on its page: its frame's box with its transform
/// applied, or for point text a box at its origin sized by its words.
fn text_bounds(text: &Text) -> [f64; 4] {
    if let Some(rect) = text.bounds() {
        return [rect.x0, rect.y0, rect.width(), rect.height()];
    }
    let origin = text
        .transform
        .map(kurbo::Point::ZERO)
        .unwrap_or(kurbo::Point::ZERO);
    let size = text.style.chars.size.unwrap_or(24.0);
    let lines = text.content.text().lines().count().max(1) as f64;
    let longest = text
        .content
        .text()
        .lines()
        .map(|line| line.chars().count())
        .max()
        .unwrap_or(1) as f64;
    [
        origin.x,
        origin.y,
        (longest * size * 0.6).max(size),
        lines * size * 1.2,
    ]
}

/// `image` shrunk to the preview height, as WebP.
fn preview(image: &DynamicImage) -> anyhow::Result<Vec<u8>> {
    ensure!(image.width() > 0 && image.height() > 0, "the page is empty");
    let height = image.height().min(PREVIEW_HEIGHT);
    let width = ((u64::from(image.width()) * u64::from(height)) / u64::from(image.height()))
        .clamp(1, 16_383) as u32;
    let shrunk = image::imageops::thumbnail(&image.to_rgba8(), width, height);
    let encoder = webp::Encoder::from_rgba(shrunk.as_raw(), shrunk.width(), shrunk.height());
    let encoded = encoder
        .encode_simple(false, 85.0)
        .map_err(|error| anyhow::anyhow!("libwebp failed with {error:?}"))?;
    Ok(encoded.to_vec())
}

/// Ink strength per pixel, 0 (paper) to 1 (black), at search size.
struct Ink {
    width: usize,
    height: usize,
    values: Vec<f32>,
}

impl Ink {
    fn of(image: &DynamicImage) -> Self {
        let scale = f64::from(SEARCH_SIDE) / f64::from(image.width().max(image.height()));
        let (width, height) = if scale < 1.0 {
            (
                ((f64::from(image.width()) * scale).round() as u32).max(1),
                ((f64::from(image.height()) * scale).round() as u32).max(1),
            )
        } else {
            (image.width(), image.height())
        };
        let gray: GrayImage = image::imageops::thumbnail(&image.to_luma8(), width, height);
        Self {
            width: width as usize,
            height: height as usize,
            values: gray
                .pixels()
                .map(|p| 1.0 - f32::from(p[0]) / 255.0)
                .collect(),
        }
    }

    /// Bilinear ink at fractional pixel coordinates; paper outside.
    fn at(&self, x: f64, y: f64) -> f64 {
        if x < 0.0 || y < 0.0 || x > (self.width - 1) as f64 || y > (self.height - 1) as f64 {
            return 0.0;
        }
        let (x0, y0) = (x.floor() as usize, y.floor() as usize);
        let (x1, y1) = ((x0 + 1).min(self.width - 1), (y0 + 1).min(self.height - 1));
        let (fx, fy) = (x - x0 as f64, y - y0 as f64);
        let v = |x: usize, y: usize| f64::from(self.values[y * self.width + x]);
        v(x0, y0) * (1.0 - fx) * (1.0 - fy)
            + v(x1, y0) * fx * (1.0 - fy)
            + v(x0, y1) * (1.0 - fx) * fy
            + v(x1, y1) * fx * fy
    }

    /// The ink's bounding box and centroid, for the search seed.
    fn bounds(&self) -> Option<([f64; 2], [f64; 2], [f64; 2])> {
        let (mut min, mut max) = ([f64::MAX; 2], [f64::MIN; 2]);
        let (mut sum, mut weight) = ([0.0; 2], 0.0);
        for y in 0..self.height {
            for x in 0..self.width {
                let value = f64::from(self.values[y * self.width + x]);
                if value > 0.35 {
                    min = [min[0].min(x as f64), min[1].min(y as f64)];
                    max = [max[0].max(x as f64), max[1].max(y as f64)];
                    sum = [sum[0] + x as f64 * value, sum[1] + y as f64 * value];
                    weight += value;
                }
            }
        }
        (weight > 0.0).then(|| (min, max, [sum[0] / weight, sum[1] / weight]))
    }
}

/// A similarity transform placing reference pixels on work pixels:
/// `work = centre + scale · R(turn) · (reference − reference_centre) + shift`.
#[derive(Clone, Copy)]
struct Similarity {
    shift: [f64; 2],
    scale: f64,
    turn: f64,
}

impl Similarity {
    fn place(&self, work: &Ink, reference: &Ink, point: [f64; 2]) -> [f64; 2] {
        let (wc, rc) = (centre(work), centre(reference));
        let (dx, dy) = (point[0] - rc[0], point[1] - rc[1]);
        let (sin, cos) = self.turn.sin_cos();
        [
            wc[0] + self.shift[0] + self.scale * (cos * dx - sin * dy),
            wc[1] + self.shift[1] + self.scale * (sin * dx + cos * dy),
        ]
    }

    /// The reference pixel a work pixel reads, the inverse of `place`.
    fn read(&self, work: &Ink, reference: &Ink, point: [f64; 2]) -> [f64; 2] {
        let (wc, rc) = (centre(work), centre(reference));
        let (dx, dy) = (
            (point[0] - wc[0] - self.shift[0]) / self.scale,
            (point[1] - wc[1] - self.shift[1]) / self.scale,
        );
        let (sin, cos) = self.turn.sin_cos();
        [rc[0] + cos * dx + sin * dy, rc[1] - sin * dx + cos * dy]
    }
}

fn centre(ink: &Ink) -> [f64; 2] {
    [(ink.width - 1) as f64 / 2.0, (ink.height - 1) as f64 / 2.0]
}

/// How well the reference's ink agrees with the work's under `place`:
/// Pearson correlation over a sample grid, which brightness and
/// contrast differences between a scan and a digital edition barely
/// move. Sampling every other pixel keeps the search fast.
fn score(work: &Ink, reference: &Ink, place: &Similarity) -> f64 {
    let (mut n, mut sw, mut sr, mut sww, mut srr, mut swr) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    let mut y = 0;
    while y < work.height {
        let mut x = 0;
        while x < work.width {
            let w = f64::from(work.values[y * work.width + x]);
            let q = place.read(work, reference, [x as f64, y as f64]);
            let r = reference.at(q[0], q[1]);
            n += 1.0;
            sw += w;
            sr += r;
            sww += w * w;
            srr += r * r;
            swr += w * r;
            x += 2;
        }
        y += 2;
    }
    let covariance = swr - sw * sr / n;
    let spread = ((sww - sw * sw / n) * (srr - sr * sr / n)).sqrt();
    if spread <= f64::EPSILON {
        0.0
    } else {
        (covariance / spread).clamp(-1.0, 1.0)
    }
}

/// The ink overlap (Dice) under `place`, for the confidence: identical
/// pages score 1, unrelated ones near 0.
fn overlap(work: &Ink, reference: &Ink, place: &Similarity) -> f64 {
    let (mut both, mut either) = (0.0, 0.0);
    for y in 0..work.height {
        for x in 0..work.width {
            let w = f64::from(work.values[y * work.width + x]) > 0.35;
            let q = place.read(work, reference, [x as f64, y as f64]);
            let r = reference.at(q[0], q[1]) > 0.35;
            both += f64::from(w && r);
            either += f64::from(w) + f64::from(r);
        }
    }
    if either == 0.0 {
        0.0
    } else {
        2.0 * both / either
    }
}

/// Searches the similarity transform that best lays the reference's
/// drawing over the work page's, and answers its corners and score.
fn propose(work_image: &DynamicImage, reference_image: &DynamicImage) -> AlignmentProposal {
    let work = Ink::of(work_image);
    let reference = Ink::of(reference_image);
    // Seed: match the ink bounding boxes' size and centroids; without
    // ink on either side, fit the reference inside the work page.
    let mut best = match (work.bounds(), reference.bounds()) {
        (Some((wmin, wmax, wcentroid)), Some((rmin, rmax, rcentroid))) => {
            let scale = (((wmax[0] - wmin[0]) / (rmax[0] - rmin[0]).max(1.0))
                + ((wmax[1] - wmin[1]) / (rmax[1] - rmin[1]).max(1.0)))
                / 2.0;
            let placed = Similarity {
                shift: [0.0, 0.0],
                scale: scale.clamp(0.2, 5.0),
                turn: 0.0,
            }
            .place(&work, &reference, rcentroid);
            Similarity {
                shift: [wcentroid[0] - placed[0], wcentroid[1] - placed[1]],
                scale: scale.clamp(0.2, 5.0),
                turn: 0.0,
            }
        }
        _ => Similarity {
            shift: [0.0, 0.0],
            scale: (work.width as f64 / reference.width as f64)
                .min(work.height as f64 / reference.height as f64),
            turn: 0.0,
        },
    };
    // Coordinate descent with shrinking steps: shift in pixels, scale
    // as a factor, turn in radians.
    let mut best_score = score(&work, &reference, &best);
    let mut steps = [8.0, 8.0, 0.04, 0.02];
    while steps[0] > 0.05 {
        let mut improved = false;
        for axis in 0..4 {
            for sign in [1.0, -1.0] {
                let mut trial = best;
                match axis {
                    0 => trial.shift[0] += sign * steps[0],
                    1 => trial.shift[1] += sign * steps[1],
                    2 => trial.scale *= 1.0 + sign * steps[2],
                    _ => trial.turn += sign * steps[3],
                }
                if !(0.1..=10.0).contains(&trial.scale) || trial.turn.abs() > 0.35 {
                    continue;
                }
                let value = score(&work, &reference, &trial);
                if value > best_score + 1e-9 {
                    best = trial;
                    best_score = value;
                    improved = true;
                }
            }
        }
        if !improved {
            steps = [
                steps[0] / 2.0,
                steps[1] / 2.0,
                steps[2] / 2.0,
                steps[3] / 2.0,
            ];
        }
    }
    let confidence = (100.0
        * (0.65 * overlap(&work, &reference, &best) + 0.35 * best_score.max(0.0)))
    .clamp(0.0, 100.0);
    let corners = [
        [0.0, 0.0],
        [reference.width as f64 - 1.0, 0.0],
        [reference.width as f64 - 1.0, reference.height as f64 - 1.0],
        [0.0, reference.height as f64 - 1.0],
    ]
    .map(|corner| {
        let placed = best.place(&work, &reference, corner);
        [
            placed[0] / (work.width - 1).max(1) as f64,
            placed[1] / (work.height - 1).max(1) as f64,
        ]
    });
    AlignmentProposal {
        corners,
        confidence,
    }
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, GrayImage, Luma};

    use super::propose;

    /// A page-like drawing: panel frames and strokes, no lettering.
    fn page(width: u32, height: u32) -> DynamicImage {
        let mut image = GrayImage::from_pixel(width, height, Luma([255]));
        for y in 0..height {
            for x in 0..width {
                let panel = (20..width - 20).contains(&x)
                    && ((20..24).contains(&y)
                        || (height / 2..height / 2 + 4).contains(&y)
                        || (height - 24..height - 20).contains(&y));
                let stroke = (x * 7 + y * 3) % 61 < 3 && x > 30 && x < width - 30;
                if panel || stroke {
                    image.put_pixel(x, y, Luma([0]));
                }
            }
        }
        DynamicImage::ImageLuma8(image)
    }

    #[test]
    fn identical_pages_propose_the_identity_with_full_confidence() {
        let proposal = propose(&page(200, 300), &page(200, 300));
        assert!(proposal.confidence > 95.0, "{}", proposal.confidence);
        assert!(proposal.corners[0][0].abs() < 0.02);
        assert!((proposal.corners[2][0] - 1.0).abs() < 0.02);
        assert!((proposal.corners[2][1] - 1.0).abs() < 0.02);
    }

    #[test]
    fn a_shifted_smaller_reference_is_found() {
        // The reference drawn at 80% inside a larger work page, offset.
        let reference = page(160, 240);
        let mut work = GrayImage::from_pixel(220, 320, Luma([255]));
        image::imageops::overlay(&mut work, &reference.to_luma8(), 24, 36);
        let proposal = propose(&DynamicImage::ImageLuma8(work), &reference);
        assert!(proposal.confidence > 80.0, "{}", proposal.confidence);
        // Top-left lands near (24/219, 36/319).
        assert!(
            (proposal.corners[0][0] - 24.0 / 219.0).abs() < 0.03,
            "{:?}",
            proposal.corners
        );
        assert!(
            (proposal.corners[0][1] - 36.0 / 319.0).abs() < 0.03,
            "{:?}",
            proposal.corners
        );
    }

    #[test]
    fn an_unrelated_reference_scores_low() {
        let blank = DynamicImage::ImageLuma8(GrayImage::from_pixel(200, 300, Luma([255])));
        let proposal = propose(&page(200, 300), &blank);
        assert!(proposal.confidence < 80.0, "{}", proposal.confidence);
    }
}
