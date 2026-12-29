//! ogkalu's comic text and bubble detector: RT-DETR v2 boxes for
//! bubbles, the text inside them, and free text, trained on manga,
//! webtoon, manhua, and western comics. In «Occidental Completo»
//! its text boxes rescue the texts Koharu Layout HighRes missed:
//! they become blocks of their own, marked doubtful.
//!
//! Checkpoint (Apache-2.0; downloaded on first use, never bundled):
//! https://huggingface.co/ogkalu/comic-text-and-bubble-detector/tree/16e8a622f91fabc6b5b65c96d32d1183f8843546

use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use image::{DynamicImage, imageops::FilterType};
use koharu_runtime::Repository;

const REPOSITORY: Repository = Repository::model(
    "ogkalu/comic-text-and-bubble-detector",
    "16e8a622f91fabc6b5b65c96d32d1183f8843546",
);
const FILE: &str = "detector.onnx";
/// The ONNX file's SHA-256 at the pinned commit, as its LFS object id.
const SHA256: &str = "065744e91c0594ad8663aa8b870ce3fb27222942eded5a3cc388ce23421bd195";
/// The training size; pages are resized to it, not cropped.
const RESOLUTION: u32 = 640;
const THRESHOLD: f32 = 0.4;
const QUERIES: usize = 300;

/// What a box holds: a bubble, text inside a bubble, or free text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextKind {
    Bubble,
    TextBubble,
    TextFree,
}

impl TextKind {
    fn from_class(class: i64) -> Option<Self> {
        match class {
            0 => Some(Self::Bubble),
            1 => Some(Self::TextBubble),
            2 => Some(Self::TextFree),
            _ => None,
        }
    }

    /// The kind's name in the shadow summary.
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Bubble => "globo",
            Self::TextBubble => "texto en globo",
            Self::TextFree => "texto libre",
        }
    }
}

/// One box ogkalu found, in page pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextBox {
    pub kind: TextKind,
    pub score: f32,
    /// `[x0, y0, x1, y1]`, clipped to the page.
    pub bbox: [f32; 4],
}

pub struct Ogkalu {
    session: Mutex<Option<ort::session::Session>>,
    provider: Mutex<&'static str>,
    path: std::path::PathBuf,
}

impl Ogkalu {
    pub async fn load(device: &crate::Device) -> Result<Self> {
        let [path] = REPOSITORY
            .resolve([FILE])
            .await
            .context("failed to resolve ogkalu's file")?;
        if !crate::comic_layout::verified(&path, SHA256)? {
            fs_err::remove_file(&path)?;
            let [path] = REPOSITORY.resolve([FILE]).await?;
            ensure!(
                crate::comic_layout::verified(&path, SHA256)?,
                "ogkalu's model doesn't match its pinned SHA-256"
            );
            return Self::open(&path, device);
        }
        Self::open(&path, device)
    }

    fn open(path: &std::path::Path, device: &crate::Device) -> Result<Self> {
        crate::western_ocr::init_runtime()?;
        let (session, provider) =
            crate::restore::session_on(path, device).context("couldn't load ogkalu's model")?;
        Ok(Self {
            session: Mutex::new(Some(session)),
            provider: Mutex::new(provider),
            path: path.to_path_buf(),
        })
    }

    /// The execution provider the session runs on.
    #[must_use]
    pub fn provider(&self) -> &'static str {
        self.provider.lock().map_or("CPU", |provider| *provider)
    }

    /// The boxes on `image`, best score first. The export rescales
    /// boxes itself from `orig_target_sizes`, which it reads as
    /// `[width, height]` — verified against the fixture page, whose
    /// boxes overflow the page in the other order. Pixels are only
    /// rescaled to 0–1: its preprocessor does not normalize.
    pub fn inference(&self, image: &DynamicImage) -> Result<Vec<TextBox>> {
        ensure!(
            image.width() > 0 && image.height() > 0,
            "cannot detect on an empty image"
        );
        let resized = image::imageops::resize(
            &image.to_rgb8(),
            RESOLUTION,
            RESOLUTION,
            FilterType::Triangle,
        );
        let side = RESOLUTION as usize;
        let mut input = vec![0f32; 3 * side * side];
        for (x, y, pixel) in resized.enumerate_pixels() {
            for channel in 0..3 {
                input[channel * side * side + (y as usize) * side + x as usize] =
                    f32::from(pixel[channel]) / 255.0;
            }
        }
        match self.run(&input, image.width(), image.height()) {
            Ok(boxes) => Ok(boxes),
            Err(error) if self.provider() != "CPU" => {
                // DirectML can register and still fail inside a fused
                // convolution; the rescue is worth more on CPU than lost.
                eprintln!(
                    "ogkalu: {} failed ({error:#}); running on CPU",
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
            .map_err(|_| anyhow::anyhow!("ogkalu session lock poisoned"))?;
        drop(session.take());
        *self
            .provider
            .lock()
            .map_err(|_| anyhow::anyhow!("ogkalu provider lock poisoned"))? = "CPU";
        *session = Some(
            crate::restore::cpu_session(&self.path)
                .context("couldn't load the ogkalu model on CPU")?,
        );
        Ok(())
    }

    fn run(&self, input: &[f32], width: u32, height: u32) -> Result<Vec<TextBox>> {
        let side = RESOLUTION as usize;
        let tensor = ort::value::Tensor::from_array((
            [1usize, 3, side, side],
            input.to_vec().into_boxed_slice(),
        ))
        .map_err(|error| anyhow::anyhow!("{error}"))?;
        let sizes = ort::value::Tensor::from_array((
            [1usize, 2],
            vec![i64::from(width), i64::from(height)].into_boxed_slice(),
        ))
        .map_err(|error| anyhow::anyhow!("{error}"))?;
        let mut guard = self
            .session
            .lock()
            .map_err(|_| anyhow::anyhow!("ogkalu session lock poisoned"))?;
        let session = guard
            .as_mut()
            .ok_or_else(|| anyhow::anyhow!("the ogkalu model has no session"))?;
        let outputs = session
            .run(ort::inputs![tensor, sizes])
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        // `labels`, `boxes`, `scores`, in the export's order.
        let (labels_shape, labels) = outputs[0]
            .try_extract_tensor::<i64>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        let (boxes_shape, boxes) = outputs[1]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        let (scores_shape, scores) = outputs[2]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        ensure!(
            **labels_shape == [1, QUERIES as i64]
                && **boxes_shape == [1, QUERIES as i64, 4]
                && **scores_shape == [1, QUERIES as i64],
            "unexpected ogkalu output shapes {labels_shape:?} {boxes_shape:?} {scores_shape:?}"
        );
        Ok(boxes_kept(labels, boxes, scores, width, height, THRESHOLD))
    }
}

/// The kept boxes of one inference: over the threshold, clipped to
/// the page, duplicates of a kind suppressed, best score first.
fn boxes_kept(
    labels: &[i64],
    boxes: &[f32],
    scores: &[f32],
    width: u32,
    height: u32,
    threshold: f32,
) -> Vec<TextBox> {
    let mut kept: Vec<TextBox> = Vec::new();
    for query in 0..QUERIES {
        let Some(kind) = TextKind::from_class(labels[query]) else {
            continue;
        };
        let score = scores[query];
        if score <= threshold {
            continue;
        }
        let [x0, y0, x1, y1] = boxes[query * 4..query * 4 + 4]
            .try_into()
            .expect("four box values");
        let bbox = [
            x0.clamp(0.0, width as f32),
            y0.clamp(0.0, height as f32),
            x1.clamp(0.0, width as f32),
            y1.clamp(0.0, height as f32),
        ];
        if bbox[2] <= bbox[0] || bbox[3] <= bbox[1] {
            continue;
        }
        kept.push(TextBox { kind, score, bbox });
    }
    kept.sort_by(|left, right| right.score.total_cmp(&left.score));
    let mut found: Vec<TextBox> = Vec::with_capacity(kept.len());
    for text_box in kept {
        if found.iter().any(|kept| {
            kept.kind == text_box.kind
                && crate::comic_layout::overlap(kept.bbox, text_box.bbox) > 0.7
        }) {
            continue;
        }
        found.push(text_box);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::{QUERIES, TextKind, boxes_kept};

    #[test]
    fn kinds_map_and_duplicates_go() {
        let mut labels = vec![9; QUERIES];
        let mut boxes = vec![0.0; QUERIES * 4];
        let mut scores = vec![0.0; QUERIES];
        let set = |labels: &mut [i64],
                   boxes: &mut [f32],
                   scores: &mut [f32],
                   query: usize,
                   class: i64,
                   score: f32,
                   bbox: [f32; 4]| {
            labels[query] = class;
            boxes[query * 4..query * 4 + 4].copy_from_slice(&bbox);
            scores[query] = score;
        };
        set(
            &mut labels,
            &mut boxes,
            &mut scores,
            0,
            1,
            0.9,
            [10.0, 10.0, 110.0, 60.0],
        );
        set(
            &mut labels,
            &mut boxes,
            &mut scores,
            1,
            1,
            0.8,
            [12.0, 10.0, 112.0, 60.0],
        );
        set(
            &mut labels,
            &mut boxes,
            &mut scores,
            2,
            2,
            0.7,
            [200.0, 10.0, 300.0, 40.0],
        );
        // ogkalu's id2label, in order: bubble, text_bubble, text_free.
        assert_eq!(TextKind::from_class(0), Some(TextKind::Bubble));
        assert_eq!(TextKind::from_class(1), Some(TextKind::TextBubble));
        assert_eq!(TextKind::from_class(2), Some(TextKind::TextFree));
        assert_eq!(TextKind::from_class(3), None);
        let found = boxes_kept(&labels, &boxes, &scores, 1000, 2000, 0.4);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].kind, TextKind::TextBubble);
        assert_eq!(found[1].kind, TextKind::TextFree);
    }
}
