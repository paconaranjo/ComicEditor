//! Detection: the page's panels, balloons, and blocks in reading order, in
//! place of the ones there, whoever made them. A block gets its source's
//! frame, tilt, and direction, and its mask.

mod layers;
mod model;
mod tree;

use std::collections::BTreeMap;

use image::DynamicImage;
use koharu_ml::comic_layout::{ComicLayout, RegionKind, overlap};
use koharu_ml::koharu_layout_highres::{
    Layout, Options, ReadingOrder as LayoutReadingOrder, Typography,
};
use koharu_ml::ogkalu::{Ogkalu, TextKind};
use koharu_ml::yuzumarker_font_detection::Kernel;
use koharu_scene::{Content, Layer, Op, PageId, Project, locked_inside};
use kurbo::Rect;
use rayon::prelude::*;
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};

pub use self::model::Detector;
use super::{Task, key};
use crate::{Event, PipelineConfig, Stage};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct DetectorConfig {
    pub model: Detector,
    /// Which way the page's rows run: manga right to left, western left to
    /// right. Detection lays the blocks out in this order, and the layers and story
    /// panels, the canvas numbers, translation and the PSD export all follow
    /// it; changing it takes a fresh detection to renumber a page.
    pub reading_order: ReadingOrder,
    /// Whether onomatopoeia get blocks, as text does.
    pub onomatopoeia: bool,
    /// Whether YuzuMarker.FontDetection reads each lettering's style, which
    /// placement letters its translation in; antique without it.
    pub style: bool,
    /// How far a block's mask reaches past its glyphs, in pixels, or a few.
    pub dilation: Option<u8>,
    pub thresholds: Thresholds,
}

/// The order a page's panels and lettering are read in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[derive(specta::Type)]
pub enum ReadingOrder {
    /// Japanese comics: rows read right to left.
    Manga,
    /// Western comics: rows read left to right.
    #[default]
    Western,
}

impl From<ReadingOrder> for LayoutReadingOrder {
    fn from(order: ReadingOrder) -> Self {
        match order {
            ReadingOrder::Manga => Self::Manga,
            ReadingOrder::Western => Self::Western,
        }
    }
}

/// Each lettering class's lowest confidence a detection keeps, from 0 to 1,
/// or the model's own. Balloons and panels keep the model's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct Thresholds {
    #[serde(deserialize_with = "threshold")]
    #[specta(type = Option<f32>)]
    pub text: Option<f32>,
    #[serde(deserialize_with = "threshold")]
    #[specta(type = Option<f32>)]
    pub onomatopoeia: Option<f32>,
}

fn threshold<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f32>, D::Error> {
    let threshold = Option::<f32>::deserialize(deserializer)?;
    match threshold {
        Some(value) if !(0.0..=1.0).contains(&value) => Err(D::Error::custom(format!(
            "a detection threshold of {value} isn't between 0 and 1"
        ))),
        _ => Ok(threshold),
    }
}

/// What detection records of a layer in its `koharu` namespace: its score,
/// and how likely each kernel is to be its face and its glyph stroke over
/// its size, which placement picks its style by. A block found before
/// kernels were read has neither, and one found without the font model no
/// kernels.
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Detection {
    pub(crate) score: f32,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) kernels: BTreeMap<Kernel, f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) stroke: Option<f64>,
}

pub(crate) async fn detect(task: &Task, config: &PipelineConfig) -> anyhow::Result<()> {
    let member = &task.members[0];
    let read = member.clone();
    let scan = tokio::task::spawn_blocking(move || {
        let _span =
            tracing::info_span!("read", stage = %Stage::Detect, page = read.index + 1).entered();
        read.scan()
    })
    .await??;
    let Some((_, scan)) = scan else {
        return Ok(());
    };
    let key = key(Stage::Detect, config).expect("a detector is Koharu's");
    let config = config.detector;
    let options = Options {
        reading_order: config.reading_order.into(),
        text: config.thresholds.text,
        // The model keeps scores above a threshold, and none is above 1.
        onomatopoeia: match config.onomatopoeia {
            true => config.thresholds.onomatopoeia,
            false => Some(1.0),
        },
        ..Options::default()
    };
    let loading = key.clone();
    let events = task.events.clone();
    let (run, shown) = (member.run, member.page);
    let (scan, detected) = task
        .inference(&[member], move |models| {
            let (detector, shadow, text, _) = models.get(&loading, |device| {
                model::load(config.model, config.style, device)
            })?;
            let detected = detector.inference(&scan, &options)?;
            // Shadow: the western model reports its regions and
            // nothing else changes — Koharu's layout, with the text
            // the western model cannot see, is what the page gets.
            // A shadow failure is only the detail Actividad shows:
            // Koharu's detection above stands either way.
            if let Some(shadow) = shadow {
                let detail = shadow_detail(shadow, text, &scan);
                tracing::info!("{detail}");
                events.send(Event::Progress {
                    run,
                    page: shown,
                    stage: Stage::Detect,
                    completed: 1,
                    total: 1,
                    detail,
                });
            }
            Ok((scan, detected))
        })
        .await?;
    let page = member.page;
    // The layers are Koharu's detection even in shadow mode.
    let name = Detector::KoharuLayoutHighres.to_string();
    let (layout, typography, masks, crops) = tokio::task::spawn_blocking(move || {
        let pixels = scan.to_rgb8();
        let layout = {
            let _span = tracing::info_span!("layout").entered();
            detected.layout(&pixels)
        };
        let _span = tracing::info_span!("typography").entered();
        let typography: Vec<Option<Typography>> = layout
            .lettering
            .par_iter()
            .map(|lettering| lettering.typography(&pixels))
            .collect();
        let masks = layers::masks(&layout, &typography, config.dilation);
        let crops = config.style.then(|| layers::crops(&layout, &pixels));
        (layout, typography, masks, crops)
    })
    .await?;
    let letterings = layout.lettering.len();
    let kernels = match crops {
        None => vec![None; letterings],
        Some(crops) => {
            task.inference(&[member], move |models| {
                let (_, _, _, fonts) = models.get(&key, |device| {
                    model::load(config.model, config.style, device)
                })?;
                let fonts = fonts.as_ref().expect("reading fonts loads the font model");
                let (at, crops): (Vec<usize>, Vec<_>) = crops.into_iter().unzip();
                let _span = tracing::info_span!("fonts", crops = crops.len()).entered();
                // Each lettering's readings, one a crop, averaged.
                let mut sums: Vec<Option<(layers::Kernels, f32)>> = vec![None; letterings];
                for (at, read) in at.into_iter().zip(fonts.inference(&crops)?) {
                    let (sum, count) = sums[at].get_or_insert_with(Default::default);
                    for (kernel, probability) in read {
                        *sum.entry(kernel).or_default() += probability;
                    }
                    *count += 1.0;
                }
                Ok(sums
                    .into_iter()
                    .map(|sum| {
                        sum.map(|(sum, count)| {
                            sum.into_iter()
                                .map(|(kernel, total)| (kernel, total / count))
                                .collect()
                        })
                    })
                    .collect::<Vec<_>>())
            })
            .await?
        }
    };
    member
        .apply(Stage::Detect, move |session| {
            let project = session.project();
            ops(&project, page, &layout, &typography, &kernels, masks, &name)
        })
        .await
}

/// What Actividad shows for the shadow comparison: the regions the
/// western models found, or the warning saying why they could not
/// run. Either way it is only a report — Koharu's layers are applied
/// from its own detection, untouched by the shadow.
fn shadow_detail(
    shadow: &model::Shadow<ComicLayout>,
    text: &Option<model::Shadow<Ogkalu>>,
    scan: &DynamicImage,
) -> String {
    let shadow = match shadow {
        Ok(shadow) => shadow,
        Err(warning) => return warning.clone(),
    };
    let regions = match model::isolate("occidental en sombra no pudo ejecutarse", || {
        shadow.inference(scan)
    }) {
        Ok(regions) => regions,
        Err(warning) => return warning,
    };
    let count = |kind| regions.iter().filter(|region| region.kind == kind).count();
    let mut summary = format!(
        "occidental en sombra · {} · {} globos · {} cartelas · {} onomatopeyas · {} viñetas",
        shadow.provider(),
        count(RegionKind::Balloon),
        count(RegionKind::Narration),
        count(RegionKind::Onomatopoeia),
        count(RegionKind::Panel),
    );
    // Occidental Completo: ogkalu adds the text, and the summary
    // says how the two western models agree — bubbles both found,
    // and texts sitting in a balloon or narration block of the
    // layout model. If ogkalu fails, the western summary stands
    // and the warning rides along with it.
    if let Some(text) = text {
        match text {
            Err(warning) => summary = format!("{summary} · {warning}"),
            Ok(text) => {
                match model::isolate("ogkalu en sombra no pudo ejecutarse", || {
                    text.inference(scan)
                }) {
                    Err(warning) => summary = format!("{summary} · {warning}"),
                    Ok(boxes) => {
                        let texts = |kind| boxes.iter().filter(|found| found.kind == kind).count();
                        let containers: Vec<_> = regions
                            .iter()
                            .filter(|region| {
                                matches!(region.kind, RegionKind::Balloon | RegionKind::Narration)
                            })
                            .collect();
                        let agreed = boxes
                            .iter()
                            .filter(|found| found.kind == TextKind::Bubble)
                            .filter(|found| {
                                containers
                                    .iter()
                                    .any(|region| overlap(region.bbox, found.bbox) > 0.5)
                            })
                            .count();
                        let inside = boxes
                            .iter()
                            .filter(|found| found.kind != TextKind::Bubble)
                            .filter(|found| {
                                let center = [
                                    (found.bbox[0] + found.bbox[2]) / 2.0,
                                    (found.bbox[1] + found.bbox[3]) / 2.0,
                                ];
                                containers.iter().any(|region| {
                                    center[0] >= region.bbox[0]
                                        && center[0] <= region.bbox[2]
                                        && center[1] >= region.bbox[1]
                                        && center[1] <= region.bbox[3]
                                })
                            })
                            .count();
                        summary = format!(
                            "Occidental Completo en sombra · {} · {} globos · {} cartelas · {} onomatopeyas · {} viñetas · {} textos en globo · {} textos libres · {} globos de acuerdo · {} textos dentro",
                            shadow.provider(),
                            count(RegionKind::Balloon),
                            count(RegionKind::Narration),
                            count(RegionKind::Onomatopoeia),
                            count(RegionKind::Panel),
                            texts(TextKind::TextBubble),
                            texts(TextKind::TextFree),
                            agreed,
                            inside,
                        );
                        for found in &boxes {
                            tracing::info!(
                                kind = found.kind.label(),
                                score = found.score,
                                bbox = ?found.bbox,
                                "shadow text"
                            );
                        }
                    }
                }
            }
        }
    }
    for region in &regions {
        tracing::info!(
            kind = region.kind.label(),
            score = region.score,
            bbox = ?region.bbox,
            mask_pixels = region.mask_pixels,
            "shadow region"
        );
    }
    summary
}

/// The ops putting the layout's parts in place of the page's, but the blocks
/// kept, whose lettering takes no second one. They go where the page's first
/// part is, over what lay under its texts, or on a page with none, over its
/// bottom raster, which repairs to the scan are painted on.
fn ops(
    project: &Project,
    page: PageId,
    layout: &Layout,
    typography: &[Option<Typography>],
    kernels: &[Option<layers::Kernels>],
    masks: Vec<Option<layers::Grown>>,
    model: &str,
) -> anyhow::Result<Vec<Op>> {
    let Ok(found) = project.page(page) else {
        return Ok(Vec::new());
    };
    let mut ops = Vec::new();
    removals(&found.layers, &mut ops);
    let kept = kept(project, page);
    let at = (found.layers.iter().position(is_part))
        .unwrap_or_else(|| usize::from(found.bottom_raster().is_some()));
    ops.extend(layers::additions(
        layout,
        typography,
        kernels,
        masks,
        &kept,
        (page, at),
        model,
    )?);
    Ok(ops)
}

/// The boxes of the blocks `removals` leaves on the page: the locked ones and
/// those in a locked layer.
fn kept(project: &Project, page: PageId) -> Vec<Rect> {
    project
        .blocks(page)
        .unwrap_or_default()
        .into_iter()
        .filter(|(id, _)| project.locked_at(*id).is_some())
        .filter_map(|(_, block)| block.source.bounds())
        .collect()
}

/// Removes the page's panels, balloons, and blocks, each with what's inside
/// it, but a locked one, which the user keeps. One holding a locked layer
/// stays, as the scene removes no layer with a lock inside, and the panels,
/// balloons, and blocks in it go.
fn removals(layers: &[Layer], ops: &mut Vec<Op>) {
    for layer in layers.iter().filter(|layer| !layer.locked) {
        if is_part(layer) && locked_inside(layer).is_none() {
            ops.push(Op::RemoveLayer {
                layer: layer.id.into(),
            });
        } else {
            removals(&layer.children, ops);
        }
    }
}

/// Whether `layer` is a part of the page as detection finds them.
fn is_part(layer: &Layer) -> bool {
    matches!(
        layer.content,
        Content::Panel(_) | Content::Balloon(_) | Content::Block(_)
    )
}

#[cfg(test)]
mod tests {
    use anyhow::{Context as _, Result, bail};
    use koharu_ml::koharu_layout_highres::{Kind, Lettering, Mask};
    use koharu_scene::{Edit, LayerId, Session};
    use serde_json::json;

    use super::*;

    /// The new parts go over the bottom raster, where the old ones were.
    #[test]
    fn detecting_again_keeps_a_locked_block_and_adds_no_second() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        let outline = "M0 0 L200 0 L200 160 L0 160 Z";
        let block = |x: f64, locked: bool| {
            json!({"kind": "block", "locked": locked, "source": {"frame": {"box": {
                "bounds": {"x": x, "y": 20.0, "width": 40.0, "height": 120.0},
            }}}})
        };
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!([
                {"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}},
                {"op": "add_layer", "page": "$p", "index": 0, "layer": {"kind": "raster"}},
                {"op": "add_layer", "id": "$panel", "page": "$p", "index": 1,
                    "layer": {"kind": "panel", "outline": outline}},
                {"op": "add_layer", "id": "$balloon", "page": "$p", "parent": "$panel", "index": 0,
                    "layer": {"kind": "balloon", "outline": outline}},
                {"op": "add_layer", "page": "$p", "parent": "$balloon", "index": 0,
                    "layer": block(20.0, true)},
                {"op": "add_layer", "page": "$p", "parent": "$balloon", "index": 1,
                    "layer": block(80.0, false)},
            ]))?,
        })?;
        let blocks = |project: &Project, page| -> Result<Vec<LayerId>> {
            let blocks = project.blocks(page)?;
            Ok(blocks.into_iter().map(|(id, _)| id).collect())
        };
        let project = session.project();
        let page = project.pages().next().context("a page")?.id;
        let &[kept, beside] = &blocks(&project, page)?[..] else {
            bail!("two blocks");
        };
        // Both letterings, found again where they were.
        let lettering = |x: f32| Lettering {
            kind: Kind::Text,
            score: 0.9,
            bbox: [x, 20.0, x + 40.0, 140.0],
            mask: Mask {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                pixels: Vec::new(),
            },
            bubble: None,
            panel: None,
            room: None,
        };
        let layout = Layout {
            width: 400,
            height: 400,
            lettering: vec![lettering(20.0), lettering(80.0)],
            bubbles: Vec::new(),
            panels: Vec::new(),
        };
        let masks = layers::masks(&layout, &[None, None], None);
        let ops = ops(
            &project,
            page,
            &layout,
            &[None, None],
            &[None, None],
            masks,
            "test",
        )?;
        session.apply(Edit {
            label: "detect".to_owned(),
            ops,
        })?;
        let found = blocks(&session.project(), page)?;
        assert_eq!(found.len(), 2);
        assert!(found.contains(&kept) && !found.contains(&beside));
        assert!(session.project().page(page)?.bottom_raster().is_some());
        Ok(())
    }

    /// A shadow model that could not load is only the warning
    /// Actividad shows; Koharu's detection is applied regardless.
    #[test]
    fn shadow_load_failure_is_only_a_warning() {
        let warning = "occidental en sombra no pudo cargarse (sin modelo); \
                       la detección de Koharu sigue sin la comparación en sombra"
            .to_owned();
        let detail = shadow_detail(&Err(warning.clone()), &None, &DynamicImage::new_rgb8(1, 1));
        assert_eq!(detail, warning);
    }
}
