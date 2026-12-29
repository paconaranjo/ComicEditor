//! Western comic layout regions from meangrinch's RF-DETR Seg 2XL,
//! run beside Koharu Layout HighRes: it proposes balloons,
//! narration blocks, sound effects, and panels, but has no `text`
//! class, so it cannot replace the detector that feeds OCR and
//! cleanup; detection uses its regions to classify Koharu's blocks
//! and regroup them into existing containers only.
//!
//! Checkpoint (academic and non-commercial use only; downloaded on
//! first use, never bundled):
//! https://huggingface.co/meangrinch/rfdetr-seg-2xlarge-comic-layout/tree/feb8d0f49f3bcfc9082035584ab46e33ddea167a
//! Author's integration, whose square resize this follows:
//! https://github.com/meangrinch/MangaTranslator/blob/main/core/ml/rfdetr_layout.py

use std::{io::Read, sync::Mutex};

use anyhow::{Context, Result, ensure};
use image::{DynamicImage, imageops::FilterType};
use koharu_runtime::Repository;
use sha2::{Digest, Sha256};

const REPOSITORY: Repository = Repository::model(
    "meangrinch/rfdetr-seg-2xlarge-comic-layout",
    "feb8d0f49f3bcfc9082035584ab46e33ddea167a",
);
const FILE: &str = "onnx/rfdetr-seg-2xlarge-comic-layout.onnx";
/// The ONNX file's SHA-256 at the pinned commit, as its LFS object id.
const SHA256: &str = "21ac8daa8e7873ae7a11e136c2092f276f2f4a247cea99528bd0cd616a42ec1a";
/// The export's fixed input side; the author recommends inference at
/// 1056 even though training ran at 864.
const RESOLUTION: u32 = 1056;
/// The checkpoint's recommended confidence threshold.
const THRESHOLD: f32 = 0.4;
/// Queries the decoder emits, each with four classes and a background
/// logit slot, and the native mask side (resolution / 4).
const QUERIES: usize = 300;
const CLASSES: usize = 5;
const MASK: usize = 264;

/// A region kind, mapped from the checkpoint's classes onto the parts
/// ComicEditor already lays out: `speech_bubble` is a balloon,
/// `narration_block` a balloon of the narration kind, `sfx_text` an
/// onomatopoeia, and `frame` a panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegionKind {
    Balloon,
    Narration,
    Onomatopoeia,
    Panel,
}

impl RegionKind {
    fn from_class(class: usize) -> Option<Self> {
        match class {
            0 => Some(Self::Balloon),
            1 => Some(Self::Narration),
            2 => Some(Self::Onomatopoeia),
            3 => Some(Self::Panel),
            _ => None,
        }
    }

    /// The kind's name in the shadow summary.
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Balloon => "globo",
            Self::Narration => "cartela",
            Self::Onomatopoeia => "onomatopeya",
            Self::Panel => "viñeta",
        }
    }
}

/// One region the shadow model found, in page pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Region {
    pub kind: RegionKind,
    pub score: f32,
    /// `[x0, y0, x1, y1]`, clipped to the page.
    pub bbox: [f32; 4],
    /// Pixels over zero in the native 264×264 mask: how much of the
    /// region the mask itself covers, for comparing runs before masks
    /// are projected onto the page.
    pub mask_pixels: usize,
}

pub struct ComicLayout {
    session: Mutex<Option<ort::session::Session>>,
    provider: Mutex<&'static str>,
    path: std::path::PathBuf,
}

impl ComicLayout {
    pub async fn load(device: &crate::Device) -> Result<Self> {
        let [path] = REPOSITORY
            .resolve([FILE])
            .await
            .context("failed to resolve the western layout model's file")?;
        if !verified(&path, SHA256)? {
            // A corrupt store file is fetched once more; a second
            // mismatch fails closed instead of running unknown weights.
            fs_err::remove_file(&path)?;
            let [path] = REPOSITORY.resolve([FILE]).await?;
            ensure!(
                verified(&path, SHA256)?,
                "the western layout model doesn't match its pinned SHA-256"
            );
            return Self::open(&path, device);
        }
        Self::open(&path, device)
    }

    fn open(path: &std::path::Path, device: &crate::Device) -> Result<Self> {
        crate::western_ocr::init_runtime()?;
        let (session, provider) = crate::restore::session_on(path, device)
            .context("couldn't load the western layout model")?;
        Ok(Self {
            session: Mutex::new(Some(session)),
            provider: Mutex::new(provider),
            path: path.to_path_buf(),
        })
    }

    /// The execution provider the session runs on: `DirectML` on a
    /// Windows GPU, `CoreML` on macOS, `CPU` otherwise.
    #[must_use]
    pub fn provider(&self) -> &'static str {
        self.provider.lock().map_or("CPU", |provider| *provider)
    }

    /// The regions on `image`, best score first. The page is resized
    /// to the export's square as the author's integration does, so
    /// boxes map back by one factor per axis.
    pub fn inference(&self, image: &DynamicImage) -> Result<Vec<Region>> {
        ensure!(
            image.width() > 0 && image.height() > 0,
            "cannot segment an empty image"
        );
        let resized = image::imageops::resize(
            &image.to_rgb8(),
            RESOLUTION,
            RESOLUTION,
            FilterType::Triangle,
        );
        let side = RESOLUTION as usize;
        let mut input = vec![0f32; 3 * side * side];
        let mean = [0.485f32, 0.456, 0.406];
        let std = [0.229f32, 0.224, 0.225];
        for (x, y, pixel) in resized.enumerate_pixels() {
            for channel in 0..3 {
                input[channel * side * side + (y as usize) * side + x as usize] =
                    (f32::from(pixel[channel]) / 255.0 - mean[channel]) / std[channel];
            }
        }
        match self.run(&input, image.width(), image.height()) {
            Ok(regions) => Ok(regions),
            Err(error) if self.provider() != "CPU" => {
                eprintln!(
                    "western layout: {} failed ({error:#}); running on CPU",
                    self.provider()
                );
                self.fall_back_to_cpu()?;
                self.run(&input, image.width(), image.height())
            }
            Err(error) => Err(error),
        }
    }

    /// Drops the failed GPU session before loading the CPU one, so
    /// both working sets never coexist on a machine that just ran
    /// out of memory; the lock is held throughout, so no inference
    /// can observe the empty slot.
    fn fall_back_to_cpu(&self) -> Result<()> {
        let mut session = self
            .session
            .lock()
            .map_err(|_| anyhow::anyhow!("western layout session lock poisoned"))?;
        drop(session.take());
        *self
            .provider
            .lock()
            .map_err(|_| anyhow::anyhow!("western layout provider lock poisoned"))? = "CPU";
        *session = Some(
            crate::restore::cpu_session(&self.path)
                .context("couldn't load the western layout model on CPU")?,
        );
        Ok(())
    }

    fn run(&self, input: &[f32], width: u32, height: u32) -> Result<Vec<Region>> {
        let side = RESOLUTION as usize;
        let tensor = ort::value::Tensor::from_array((
            [1usize, 3, side, side],
            input.to_vec().into_boxed_slice(),
        ))
        .map_err(|error| anyhow::anyhow!("{error}"))?;
        let mut guard = self
            .session
            .lock()
            .map_err(|_| anyhow::anyhow!("western layout session lock poisoned"))?;
        let session = guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("the western layout model has no session"))?;
        let outputs = session
            .run(ort::inputs![tensor])
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        // `dets`, `labels`, `masks`, in the export's order.
        let (boxes_shape, boxes) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        let (labels_shape, labels) = outputs[1]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        let (masks_shape, masks) = outputs[2]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        ensure!(
            **boxes_shape == [1, QUERIES as i64, 4]
                && **labels_shape == [1, QUERIES as i64, CLASSES as i64]
                && **masks_shape == [1, QUERIES as i64, MASK as i64, MASK as i64],
            "unexpected western layout output shapes {boxes_shape:?} {labels_shape:?} {masks_shape:?}"
        );
        Ok(regions(boxes, labels, masks, width, height, THRESHOLD))
    }
}

pub(crate) fn verified(path: &std::path::Path, expected: &str) -> Result<bool> {
    let mut file = fs_err::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()) == expected)
}

/// The kept regions of one inference: each query's best class over the
/// threshold, background excluded, duplicates of a kind suppressed,
/// best score first. Boxes arrive as normalized center and size.
fn regions(
    boxes: &[f32],
    labels: &[f32],
    masks: &[f32],
    width: u32,
    height: u32,
    threshold: f32,
) -> Vec<Region> {
    let mut kept: Vec<Region> = Vec::new();
    for query in 0..QUERIES {
        let logits = &labels[query * CLASSES..(query + 1) * CLASSES];
        let (class, score) = logits
            .iter()
            .enumerate()
            .map(|(class, logit)| (class, 1.0 / (1.0 + (-logit).exp())))
            .max_by(|left, right| left.1.total_cmp(&right.1))
            .expect("five logits");
        let Some(kind) = RegionKind::from_class(class) else {
            continue;
        };
        if score <= threshold {
            continue;
        }
        let [cx, cy, w, h] = boxes[query * 4..query * 4 + 4]
            .try_into()
            .expect("four box values");
        let bbox = [
            ((cx - w / 2.0) * width as f32).clamp(0.0, width as f32),
            ((cy - h / 2.0) * height as f32).clamp(0.0, height as f32),
            ((cx + w / 2.0) * width as f32).clamp(0.0, width as f32),
            ((cy + h / 2.0) * height as f32).clamp(0.0, height as f32),
        ];
        if bbox[2] <= bbox[0] || bbox[3] <= bbox[1] {
            continue;
        }
        let mask_pixels = masks[query * MASK * MASK..(query + 1) * MASK * MASK]
            .iter()
            .filter(|&&value| value > 0.0)
            .count();
        kept.push(Region {
            kind,
            score,
            bbox,
            mask_pixels,
        });
    }
    kept.sort_by(|left, right| right.score.total_cmp(&left.score));
    // RF-DETR emits near-duplicates of one region from several
    // queries; the shadow count keeps the best of each overlap.
    let mut regions: Vec<Region> = Vec::with_capacity(kept.len());
    for region in kept {
        if regions
            .iter()
            .any(|kept| kept.kind == region.kind && overlap(kept.bbox, region.bbox) > 0.7)
        {
            continue;
        }
        regions.push(region);
    }
    regions
}

/// Intersection over union of two boxes.
pub fn overlap(left: [f32; 4], right: [f32; 4]) -> f32 {
    let x = (left[2].min(right[2]) - left[0].max(right[0])).max(0.0);
    let y = (left[3].min(right[3]) - left[1].max(right[1])).max(0.0);
    let intersection = x * y;
    let area = |bbox: [f32; 4]| (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]);
    let union = area(left) + area(right) - intersection;
    if union <= 0.0 {
        0.0
    } else {
        intersection / union
    }
}

#[cfg(test)]
mod tests {
    use super::{CLASSES, MASK, QUERIES, RegionKind, regions};

    fn fixture() -> (Vec<f32>, Vec<f32>, Vec<f32>) {
        let mut boxes = vec![0.5; QUERIES * 4];
        let mut labels = vec![-10.0; QUERIES * CLASSES];
        let masks = vec![0.0; QUERIES * MASK * MASK];
        // A balloon, its near-duplicate, a narration block, and a
        // background winner that must not appear.
        let set = |boxes: &mut [f32],
                   labels: &mut [f32],
                   query: usize,
                   class: usize,
                   logit: f32,
                   bbox: [f32; 4]| {
            boxes[query * 4..query * 4 + 4].copy_from_slice(&bbox);
            labels[query * CLASSES + class] = logit;
        };
        set(&mut boxes, &mut labels, 0, 0, 4.0, [0.25, 0.25, 0.2, 0.2]);
        set(&mut boxes, &mut labels, 1, 0, 3.0, [0.26, 0.25, 0.2, 0.2]);
        set(&mut boxes, &mut labels, 2, 1, 2.0, [0.75, 0.1, 0.4, 0.1]);
        set(&mut boxes, &mut labels, 3, 4, 5.0, [0.5, 0.5, 0.9, 0.9]);
        set(&mut boxes, &mut labels, 4, 3, -1.0, [0.5, 0.5, 1.0, 1.0]);
        // The checkpoint's id2label, in order: speech_bubble,
        // narration_block, sfx_text, frame, then background.
        assert_eq!(RegionKind::from_class(0), Some(RegionKind::Balloon));
        assert_eq!(RegionKind::from_class(1), Some(RegionKind::Narration));
        assert_eq!(RegionKind::from_class(2), Some(RegionKind::Onomatopoeia));
        assert_eq!(RegionKind::from_class(3), Some(RegionKind::Panel));
        assert_eq!(RegionKind::from_class(4), None);
        (boxes, labels, masks)
    }

    #[test]
    fn classes_map_and_duplicates_and_background_go() {
        let (boxes, labels, masks) = fixture();
        let found = regions(&boxes, &labels, &masks, 1000, 2000, 0.4);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].kind, RegionKind::Balloon);
        assert_eq!(found[0].bbox, [150.0, 300.0, 350.0, 700.0]);
        assert_eq!(found[1].kind, RegionKind::Narration);
        assert!(found[0].score > found[1].score);
    }
}
