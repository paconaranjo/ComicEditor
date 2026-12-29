//! Detection: the page's panels, balloons, and blocks in reading order, in
//! place of the ones there, whoever made them. A block gets its source's
//! frame, tilt, and direction, and its mask.

mod layers;
mod model;
mod tree;

use std::{collections::BTreeMap, time::Instant};

use image::DynamicImage;
use koharu_ml::comic_layout::{ComicLayout, Region, RegionKind, overlap};
use koharu_ml::koharu_layout_highres::{
    Kind, Layout, Lettering, Mask, Options, ReadingOrder as LayoutReadingOrder, Typography,
};
use koharu_ml::ogkalu::{Ogkalu, TextBox, TextKind};
use koharu_ml::yuzumarker_font_detection::Kernel;
use koharu_scene::{Content, Layer, Op, PageId, Project, locked_inside};
use kurbo::Rect;
use rayon::prelude::*;
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};

pub use self::model::Detector;
use super::{Stopped, Task, key};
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

/// Detection's phases in Actividad: loading, inference, layout, and
/// writing. A CPU detection at 1920×1920 can take minutes on an
/// integrated GPU's machine, so each phase names itself and the
/// provider instead of sitting silent at 0%.
const PHASES: usize = 4;

fn progress(task: &Task, completed: usize, detail: String) {
    let member = &task.members[0];
    task.events.send(Event::Progress {
        run: member.run,
        page: member.page,
        stage: Stage::Detect,
        completed,
        total: PHASES,
        detail,
    });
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
    if member.cancel.is_cancelled() {
        return Err(Stopped.into());
    }
    tracing::info!(
        page_width = scan.width(),
        page_height = scan.height(),
        "detección: página leída"
    );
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
    let place = (member.run, member.page);
    let cancel = member.cancel.clone();
    let started = Instant::now();
    let (scan, detected, report, provider) = task
        .inference(&[member], move |models| {
            // Loading can download and load for as long as inference
            // runs; say so, as restoration does.
            events.send(Event::Progress {
                run: place.0,
                page: place.1,
                stage: Stage::Detect,
                completed: 0,
                total: 0,
                detail: "loading".to_owned(),
            });
            let (detector, shadow, text, _) = models.get(&loading, |device| {
                model::load(config.model, config.style, device)
            })?;
            if cancel.is_cancelled() {
                return Err(Stopped.into());
            }
            let provider = format!(
                "{} \u{b7} {} \u{b7} {}\u{d7}{}",
                config.model,
                detector.provider(),
                detector.resolution(),
                detector.resolution()
            );
            events.send(Event::Progress {
                run: place.0,
                page: place.1,
                stage: Stage::Detect,
                completed: 1,
                total: PHASES,
                detail: provider.clone(),
            });
            let detected = detector.inference(&scan, &options)?;
            if cancel.is_cancelled() {
                return Err(Stopped.into());
            }
            // The western layout model reports its regions, which
            // classify and regroup Koharu's blocks once its layout
            // is built, into existing containers only. With ogkalu,
            // its text boxes come back too, so the ones Koharu
            // missed can be rescued as blocks first. A western
            // failure is only the detail Actividad shows: Koharu's
            // detection above stands either way.
            let report = shadow
                .as_ref()
                .map(|shadow| shadow_report(shadow, text, &scan));
            Ok((scan, detected, report, provider))
        })
        .await?;
    tracing::info!(
        provider = %provider,
        elapsed_ms = started.elapsed().as_millis(),
        "detección: inferencia terminada"
    );
    if member.cancel.is_cancelled() {
        return Err(Stopped.into());
    }
    progress(task, 2, provider.clone());
    let page = member.page;
    // The layers are Koharu's detection, plus any text ogkalu
    // rescued in Layout Occidental.
    let name = Detector::KoharuLayoutHighres.to_string();
    let (mut detail, boxes, regions) = match report {
        Some(report) => (Some(report.detail), report.boxes, report.regions),
        None => (None, None, None),
    };
    let ogkalu_ran = boxes.is_some();
    let layout_started = Instant::now();
    let (layout, typography, masks, crops, rescued, western, fusion) =
        tokio::task::spawn_blocking(move || {
            let pixels = scan.to_rgb8();
            let mut layout = {
                let _span = tracing::info_span!("layout").entered();
                detected.layout(&pixels)
            };
            let mut rescued = rescue(
                &mut layout,
                boxes.as_deref().unwrap_or(&[]),
                config.reading_order,
            );
            let (western, fusion) = match &regions {
                Some(regions) => fuse(&mut layout, regions, config.reading_order, &mut rescued),
                None => (vec![None; layout.lettering.len()], Fusion::default()),
            };
            let _span = tracing::info_span!("typography").entered();
            let typography: Vec<Option<Typography>> = layout
                .lettering
                .par_iter()
                .map(|lettering| lettering.typography(&pixels))
                .collect();
            let mut masks = layers::masks(&layout, &typography, config.dilation);
            // A rescued block's mask is its whole box, as a manual
            // block's is: ogkalu gives a box, not a glyph mask.
            for (at, lettering) in layout.lettering.iter().enumerate() {
                if rescued[at] {
                    masks[at] = whole_box(lettering.bbox, layout.width, layout.height);
                }
            }
            let crops = config.style.then(|| layers::crops(&layout, &pixels));
            (layout, typography, masks, crops, rescued, western, fusion)
        })
        .await?;
    tracing::info!(
        provider = %provider,
        elapsed_ms = layout_started.elapsed().as_millis(),
        lettering = layout.lettering.len(),
        "detección: layout terminado"
    );
    if member.cancel.is_cancelled() {
        return Err(Stopped.into());
    }
    progress(task, 3, provider.clone());
    if let Some(detail) = &mut detail {
        if fusion.ran {
            *detail = format!(
                "{detail} · clasificados {} ({} diálogo · {} narración · {} onomatopeya) · reagrupados {} · ambiguos {} · regiones sin texto {}",
                fusion.dialogue + fusion.narration + fusion.sfx,
                fusion.dialogue,
                fusion.narration,
                fusion.sfx,
                fusion.regrouped,
                fusion.ambiguous,
                fusion.without_text,
            );
        }
        if ogkalu_ran {
            let count = rescued.iter().filter(|&&rescued| rescued).count();
            *detail = format!(
                "{detail} · {}",
                match count {
                    1 => "1 texto rescatado por ogkalu".to_owned(),
                    count => format!("{count} textos rescatados por ogkalu"),
                }
            );
        }
        tracing::info!("{detail}");
        task.events.send(Event::Progress {
            run: member.run,
            page: member.page,
            stage: Stage::Detect,
            completed: PHASES,
            total: PHASES,
            detail: detail.clone(),
        });
    }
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
    if member.cancel.is_cancelled() {
        return Err(Stopped.into());
    }
    if detail.is_none() {
        progress(task, PHASES, provider);
    }
    member
        .apply(Stage::Detect, move |session| {
            let project = session.project();
            ops(
                &project,
                page,
                &layout,
                layers::Readings {
                    typography: &typography,
                    kernels: &kernels,
                    masks,
                    rescued: &rescued,
                    western: &western,
                },
                &name,
            )
        })
        .await
}

/// What the shadow models found: the detail Actividad shows, and
/// ogkalu's boxes when it ran, for rescuing the texts Koharu missed.
/// `boxes` is `None` when ogkalu is not in the choice or could not
/// run, so no rescue is attempted and no count is reported.
struct ShadowReport {
    detail: String,
    boxes: Option<Vec<TextBox>>,
    /// The western regions, when the model ran, for `fuse`.
    regions: Option<Vec<Region>>,
}

/// The shadow comparison's report: the regions the western layout
/// model found, ogkalu's texts beside them, or the warning saying
/// why a model could not run. The layout model only ever reports;
/// ogkalu's boxes go on to `rescue`. Each model fails alone: if the
/// layout model cannot run, ogkalu still rescues, and the other way
/// round the western summary stands with ogkalu's warning on it.
fn shadow_report(
    shadow: &model::Shadow<ComicLayout>,
    text: &Option<model::Shadow<Ogkalu>>,
    scan: &DynamicImage,
) -> ShadowReport {
    let regions = match shadow {
        Ok(shadow) => match model::isolate("Layout Mixto/Occidental no pudo ejecutarse", || {
            shadow.inference(scan)
        }) {
            Ok(regions) => Some((shadow.provider(), regions)),
            Err(warning) => return ogkalu_report(warning, text, scan),
        },
        Err(warning) => return ogkalu_report(warning.clone(), text, scan),
    };
    let (provider, regions) = regions.expect("regions or a report above");
    for region in &regions {
        tracing::info!(
            kind = region.kind.label(),
            score = region.score,
            bbox = ?region.bbox,
            mask_pixels = region.mask_pixels,
            "shadow region"
        );
    }
    let count = |kind| regions.iter().filter(|region| region.kind == kind).count();
    let summary = format!(
        "Layout Mixto · {provider} · {} globos · {} cartelas · {} onomatopeyas · {} viñetas",
        count(RegionKind::Balloon),
        count(RegionKind::Narration),
        count(RegionKind::Onomatopoeia),
        count(RegionKind::Panel),
    );
    // Layout Occidental: ogkalu adds the text, and the summary
    // says how the two western models agree — bubbles both found,
    // and texts sitting in a balloon or narration block of the
    // layout model.
    let Some(text) = text else {
        return ShadowReport {
            detail: summary,
            boxes: None,
            regions: Some(regions),
        };
    };
    let boxes = match ogkalu_boxes(text, scan) {
        Ok(boxes) => boxes,
        Err(warning) => {
            return ShadowReport {
                detail: format!("{summary} · {warning}"),
                boxes: None,
                regions: Some(regions),
            };
        }
    };
    let texts = |kind| boxes.iter().filter(|found| found.kind == kind).count();
    let containers: Vec<_> = regions
        .iter()
        .filter(|region| matches!(region.kind, RegionKind::Balloon | RegionKind::Narration))
        .collect();
    let agreed = boxes
        .iter()
        .filter(|found| found.kind == TextKind::Bubble)
        .filter(|found| {
            containers
                .iter()
                .any(|region| overlap(region.bbox, found.bbox) > MATCHED)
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
    ShadowReport {
        detail: format!(
            "Layout Occidental · {provider} · {} globos · {} cartelas · {} onomatopeyas · {} viñetas · {} textos en globo · {} textos libres · {} globos de acuerdo · {} textos dentro",
            count(RegionKind::Balloon),
            count(RegionKind::Narration),
            count(RegionKind::Onomatopoeia),
            count(RegionKind::Panel),
            texts(TextKind::TextBubble),
            texts(TextKind::TextFree),
            agreed,
            inside,
        ),
        boxes: Some(boxes),
        regions: Some(regions),
    }
}

/// The report when the western layout model could not run: its
/// warning, and ogkalu's texts still rescued when it ran.
fn ogkalu_report(
    warning: String,
    text: &Option<model::Shadow<Ogkalu>>,
    scan: &DynamicImage,
) -> ShadowReport {
    let Some(text) = text else {
        return ShadowReport {
            detail: warning,
            boxes: None,
            regions: None,
        };
    };
    match ogkalu_boxes(text, scan) {
        Ok(boxes) => {
            let texts = |kind| boxes.iter().filter(|found| found.kind == kind).count();
            ShadowReport {
                detail: format!(
                    "{warning} · ogkalu · {} textos en globo · {} textos libres",
                    texts(TextKind::TextBubble),
                    texts(TextKind::TextFree),
                ),
                boxes: Some(boxes),
                regions: None,
            }
        }
        Err(ogkalu_warning) => ShadowReport {
            detail: format!("{warning} · {ogkalu_warning}"),
            boxes: None,
            regions: None,
        },
    }
}

/// ogkalu's boxes, or the warning saying why it could not run.
fn ogkalu_boxes(text: &model::Shadow<Ogkalu>, scan: &DynamicImage) -> Result<Vec<TextBox>, String> {
    let text = text.as_ref().map_err(Clone::clone)?;
    let boxes = model::isolate("ogkalu no pudo ejecutarse", || text.inference(scan))?;
    for found in &boxes {
        tracing::info!(
            kind = found.kind.label(),
            score = found.score,
            bbox = ?found.bbox,
            "ogkalu text"
        );
    }
    Ok(boxes)
}

/// What the western model classified one lettering as, recorded on
/// its block as provenance.
#[derive(Clone, Copy)]
pub(super) struct Western {
    pub(super) kind: RegionKind,
    pub(super) score: f32,
    pub(super) bbox: [f32; 4],
}

/// What `fuse` applied, for the Actividad summary.
#[derive(Default)]
struct Fusion {
    ran: bool,
    dialogue: usize,
    narration: usize,
    sfx: usize,
    regrouped: usize,
    ambiguous: usize,
    without_text: usize,
}

fn area(bbox: [f32; 4]) -> f32 {
    (bbox[2] - bbox[0]).max(0.0) * (bbox[3] - bbox[1]).max(0.0)
}

/// The share of `bbox` inside `region`.
fn containment(bbox: [f32; 4], region: [f32; 4]) -> f32 {
    let inside = (region[2].min(bbox[2]) - region[0].max(bbox[0])).max(0.0)
        * (region[3].min(bbox[3]) - region[1].max(bbox[1])).max(0.0);
    if area(bbox) > 0.0 {
        inside / area(bbox)
    } else {
        0.0
    }
}

/// Classifies each lettering from the western regions and regroups
/// it into an existing balloon or panel only: a region with no
/// matching container creates nothing, and an ambiguous lettering
/// keeps Koharu's classification and grouping. Koharu's own
/// onomatopoeia is never demoted. Returns each lettering's western
/// classification, aligned after any reordering, which `rescued`
/// follows too.
fn fuse(
    layout: &mut Layout,
    regions: &[Region],
    order: ReadingOrder,
    rescued: &mut Vec<bool>,
) -> (Vec<Option<Western>>, Fusion) {
    let mut fusion = Fusion {
        ran: true,
        ..Fusion::default()
    };
    let tolerance = 0.01 * layout.width.min(layout.height) as f32;
    let centre_in = |bbox: [f32; 4], region: [f32; 4]| {
        let centre = [(bbox[0] + bbox[2]) / 2.0, (bbox[1] + bbox[3]) / 2.0];
        centre[0] >= region[0] - tolerance
            && centre[0] <= region[2] + tolerance
            && centre[1] >= region[1] - tolerance
            && centre[1] <= region[3] + tolerance
    };
    // The confidence and containment a region needs to classify,
    // per kind: applying a change asks more than counting in shadow.
    let bar = |kind: RegionKind| match kind {
        RegionKind::Balloon => (0.50, 0.60),
        RegionKind::Narration => (0.60, 0.60),
        RegionKind::Onomatopoeia => (0.65, 0.70),
        RegionKind::Panel => (0.50, 0.50),
    };
    fusion.without_text = regions
        .iter()
        .filter(|region| region.kind != RegionKind::Panel)
        .filter(|region| {
            !layout
                .lettering
                .iter()
                .any(|lettering| containment(lettering.bbox, region.bbox) >= 0.5)
        })
        .count();
    let mut western: Vec<Option<Western>> = vec![None; layout.lettering.len()];
    for at in 0..layout.lettering.len() {
        if layout.lettering[at].kind == Kind::Onomatopoeia {
            continue;
        }
        let bbox = layout.lettering[at].bbox;
        let mut candidates: Vec<(&Region, f32)> = regions
            .iter()
            .filter(|region| region.kind != RegionKind::Panel)
            .map(|region| (region, containment(bbox, region.bbox)))
            .filter(|(region, held)| {
                let (score, share) = bar(region.kind);
                region.score >= score && *held >= share && centre_in(bbox, region.bbox)
            })
            .collect();
        // The smallest region holding the lettering wins: a caption
        // or balloon inside a panel beats the panel for classifying.
        candidates.sort_by(|left, right| area(left.0.bbox).total_cmp(&area(right.0.bbox)));
        let Some(&(winner, held)) = candidates.first() else {
            continue;
        };
        let ambiguous = candidates.iter().skip(1).any(|(rival, rival_held)| {
            rival.kind != winner.kind
                && area(rival.bbox) <= area(winner.bbox) * 1.25
                && (held - rival_held).abs() < 0.10
                && (winner.score - rival.score).abs() < 0.10
        });
        if ambiguous {
            fusion.ambiguous += 1;
            continue;
        }
        western[at] = Some(Western {
            kind: winner.kind,
            score: winner.score,
            bbox: winner.bbox,
        });
        let mut moved = false;
        match winner.kind {
            RegionKind::Balloon => fusion.dialogue += 1,
            RegionKind::Narration => fusion.narration += 1,
            RegionKind::Onomatopoeia => {
                fusion.sfx += 1;
                layout.lettering[at].kind = Kind::Onomatopoeia;
                if let Some(bubble) = layout.lettering[at].bubble.take() {
                    layout.lettering[at].panel = layout.bubbles[bubble].panel;
                    moved = true;
                }
            }
            RegionKind::Panel => unreachable!("panels do not classify"),
        }
        if matches!(winner.kind, RegionKind::Balloon | RegionKind::Narration) {
            // Regroup only into a balloon Koharu already found that
            // this region matches and that holds the lettering.
            let matched = layout
                .bubbles
                .iter()
                .enumerate()
                .map(|(bubble, found)| (bubble, overlap(found.bbox, winner.bbox)))
                .filter(|&(_, same)| same > MATCHED)
                .filter(|&(bubble, _)| containment(bbox, layout.bubbles[bubble].bbox) >= 0.5)
                .max_by(|left, right| left.1.total_cmp(&right.1))
                .map(|(bubble, _)| bubble);
            if let Some(bubble) = matched
                && layout.lettering[at].bubble != Some(bubble)
            {
                layout.lettering[at].bubble = Some(bubble);
                layout.lettering[at].panel = layout.bubbles[bubble].panel;
                moved = true;
            }
        }
        // The panel is decided apart from the kind, and only for a
        // lettering no balloon holds: a balloon's panel is its own.
        if layout.lettering[at].bubble.is_none() {
            let panel_region = regions
                .iter()
                .filter(|region| region.kind == RegionKind::Panel)
                .filter(|region| {
                    let (score, share) = bar(region.kind);
                    region.score >= score
                        && containment(bbox, region.bbox) >= share
                        && centre_in(bbox, region.bbox)
                })
                .min_by(|left, right| area(left.bbox).total_cmp(&area(right.bbox)));
            if let Some(region) = panel_region {
                let matched = layout
                    .panels
                    .iter()
                    .enumerate()
                    .map(|(panel, found)| (panel, overlap(found.bbox, region.bbox)))
                    .filter(|&(_, same)| same >= MATCHED)
                    .max_by(|left, right| left.1.total_cmp(&right.1))
                    .map(|(panel, _)| panel);
                if let Some(panel) = matched
                    && layout.lettering[at].panel != Some(panel)
                {
                    layout.lettering[at].panel = Some(panel);
                    moved = true;
                }
            }
        }
        if moved {
            fusion.regrouped += 1;
        }
    }
    reorder(layout, order, rescued, &mut western);
    for bubble in &mut layout.bubbles {
        bubble.lettering.clear();
    }
    for (at, lettering) in layout.lettering.iter().enumerate() {
        if let Some(bubble) = lettering.bubble {
            layout.bubbles[bubble].lettering.push(at);
        }
    }
    (western, fusion)
}

/// The lettering back in reading order after regrouping, by
/// insertion as `rescue` places its own; `rescued` and `western`
/// move with their lettering.
fn reorder(
    layout: &mut Layout,
    order: ReadingOrder,
    rescued: &mut Vec<bool>,
    western: &mut Vec<Option<Western>>,
) {
    let rank = |layout: &Layout, lettering: &Lettering| {
        lettering
            .bubble
            .and_then(|bubble| layout.bubbles[bubble].panel)
            .or(lettering.panel)
            .unwrap_or(layout.panels.len())
    };
    let mut placed: Vec<usize> = Vec::new();
    for at in 0..layout.lettering.len() {
        let mine = &layout.lettering[at];
        let position = placed
            .iter()
            .position(|&other| {
                let other = &layout.lettering[other];
                if rank(layout, other) != rank(layout, mine) {
                    return rank(layout, other) > rank(layout, mine);
                }
                let overlap_y =
                    (other.bbox[3].min(mine.bbox[3]) - other.bbox[1].max(mine.bbox[1])).max(0.0);
                let shorter = (other.bbox[3] - other.bbox[1]).min(mine.bbox[3] - mine.bbox[1]);
                if overlap_y > shorter / 2.0 {
                    match order {
                        ReadingOrder::Western => other.bbox[0] > mine.bbox[0],
                        ReadingOrder::Manga => other.bbox[2] < mine.bbox[2],
                    }
                } else {
                    other.bbox[1] > mine.bbox[1]
                }
            })
            .unwrap_or(placed.len());
        placed.insert(position, at);
    }
    let lettering: Vec<_> = placed
        .iter()
        .map(|&at| layout.lettering[at].clone())
        .collect();
    layout.lettering = lettering;
    *rescued = placed.iter().map(|&at| rescued[at]).collect();
    *western = placed.iter().map(|&at| western[at]).collect();
}

/// Two boxes over this share of their union are the same thing found
/// twice: the summary's agreement criterion, and the rescue's.
const MATCHED: f32 = 0.5;

/// Adds ogkalu's text boxes Koharu missed to `layout` as lettering
/// of their own, in reading order, and says which lettering they
/// are. A box matching one of Koharu's, a bubble box, a duplicate
/// of a rescued box, and a degenerate or off-page box add nothing.
/// The rescued lettering has no glyph mask — ogkalu gives a box —
/// so its block's mask is the whole box, as a manual block's is.
fn rescue(layout: &mut Layout, boxes: &[TextBox], order: ReadingOrder) -> Vec<bool> {
    let mut rescued = vec![false; layout.lettering.len()];
    let mut candidates: Vec<TextBox> = boxes
        .iter()
        .copied()
        .filter(|found| found.kind != TextKind::Bubble)
        .filter_map(|found| clipped(found, layout.width, layout.height))
        .filter(|found| {
            !layout
                .lettering
                .iter()
                .any(|lettering| overlap(lettering.bbox, found.bbox) > MATCHED)
        })
        .collect();
    // Best score first, so a duplicate pair keeps the surer box.
    candidates.sort_by(|left, right| right.score.total_cmp(&left.score));
    let mut accepted: Vec<TextBox> = Vec::new();
    for found in candidates {
        if accepted
            .iter()
            .any(|kept| overlap(kept.bbox, found.bbox) > MATCHED)
        {
            continue;
        }
        accepted.push(found);
    }
    for found in accepted {
        let bubble = holder(found.bbox, layout.bubbles.iter().map(|bubble| bubble.bbox));
        let panel = match bubble {
            Some(bubble) => layout.bubbles[bubble].panel,
            None => panel_of(found.bbox, layout),
        };
        let lettering = Lettering {
            kind: Kind::Text,
            score: found.score,
            bbox: found.bbox,
            mask: Mask {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                pixels: Vec::new(),
            },
            bubble,
            panel,
            room: None,
        };
        let at = insertion(layout, &lettering, order);
        layout.lettering.insert(at, lettering);
        rescued.insert(at, true);
    }
    // Bubble membership by index, after the insertions moved them.
    for bubble in &mut layout.bubbles {
        bubble.lettering.clear();
    }
    for (at, lettering) in layout.lettering.iter().enumerate() {
        if let Some(bubble) = lettering.bubble {
            layout.bubbles[bubble].lettering.push(at);
        }
    }
    rescued
}

/// `found` clipped to the page, or `None` when nothing of it is on
/// the page or its box is degenerate.
fn clipped(found: TextBox, width: u32, height: u32) -> Option<TextBox> {
    if !found.bbox.iter().all(|value| value.is_finite()) {
        return None;
    }
    let bbox = [
        found.bbox[0].clamp(0.0, width as f32),
        found.bbox[1].clamp(0.0, height as f32),
        found.bbox[2].clamp(0.0, width as f32),
        found.bbox[3].clamp(0.0, height as f32),
    ];
    (bbox[2] > bbox[0] && bbox[3] > bbox[1]).then_some(TextBox { bbox, ..found })
}

/// The smallest of `boxes` holding at least half of `bbox`, by area.
fn holder(bbox: [f32; 4], boxes: impl Iterator<Item = [f32; 4]>) -> Option<usize> {
    let area = |box_: [f32; 4]| (box_[2] - box_[0]) * (box_[3] - box_[1]);
    boxes
        .enumerate()
        .map(|(at, holder)| {
            let inside = (holder[2].min(bbox[2]) - holder[0].max(bbox[0])).max(0.0)
                * (holder[3].min(bbox[3]) - holder[1].max(bbox[1])).max(0.0);
            (at, inside / area(bbox), area(holder))
        })
        .filter(|&(_, share, _)| share >= 0.5)
        .min_by(|left, right| {
            right
                .1
                .total_cmp(&left.1)
                .then_with(|| left.2.total_cmp(&right.2))
        })
        .map(|(at, _, _)| at)
}

/// The panel a rescued box is read in: the one holding most of it,
/// at least a quarter, else the nearest one spanning at least half
/// its height, as the layout reads a balloon spilling over a
/// panel's side.
fn panel_of(bbox: [f32; 4], layout: &Layout) -> Option<usize> {
    if let Some(panel) = holder(bbox, layout.panels.iter().map(|panel| panel.bbox)) {
        return Some(panel);
    }
    let share = |panel: [f32; 4]| {
        let inside = (panel[2].min(bbox[2]) - panel[0].max(bbox[0])).max(0.0)
            * (panel[3].min(bbox[3]) - panel[1].max(bbox[1])).max(0.0);
        inside / ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]))
    };
    let holding = layout
        .panels
        .iter()
        .enumerate()
        .map(|(at, panel)| (at, share(panel.bbox)))
        .filter(|&(_, share)| share >= 0.25)
        .max_by(|left, right| left.1.total_cmp(&right.1))
        .map(|(at, _)| at);
    if holding.is_some() {
        return holding;
    }
    let distance = |panel: [f32; 4]| {
        let x = (panel[0] - bbox[2]).max(bbox[0] - panel[2]).max(0.0);
        let y = (panel[1] - bbox[3]).max(bbox[1] - panel[3]).max(0.0);
        x.hypot(y)
    };
    let spanned =
        |panel: [f32; 4]| (panel[3].min(bbox[3]) - panel[1].max(bbox[1])) / (bbox[3] - bbox[1]);
    layout
        .panels
        .iter()
        .enumerate()
        .filter(|(_, panel)| spanned(panel.bbox) >= 0.5)
        .min_by(|left, right| distance(left.1.bbox).total_cmp(&distance(right.1.bbox)))
        .map(|(at, _)| at)
}

/// Where a rescued lettering goes in reading order: with its
/// panel's lettering, by row and then across the row in the
/// reading direction; a free one by row among the page's.
fn insertion(layout: &Layout, rescued: &Lettering, order: ReadingOrder) -> usize {
    let rank = |panel: Option<usize>| panel.unwrap_or(layout.panels.len());
    let after = |other: &Lettering| {
        if rank(other.panel) != rank(rescued.panel) {
            return rank(other.panel) > rank(rescued.panel);
        }
        let overlap_y =
            (other.bbox[3].min(rescued.bbox[3]) - other.bbox[1].max(rescued.bbox[1])).max(0.0);
        let shorter = (other.bbox[3] - other.bbox[1]).min(rescued.bbox[3] - rescued.bbox[1]);
        if overlap_y > shorter / 2.0 {
            match order {
                ReadingOrder::Western => other.bbox[0] > rescued.bbox[0],
                ReadingOrder::Manga => other.bbox[2] < rescued.bbox[2],
            }
        } else {
            other.bbox[1] > rescued.bbox[1]
        }
    };
    layout
        .lettering
        .iter()
        .position(after)
        .unwrap_or(layout.lettering.len())
}

/// A rescued block's mask: its whole box on the page, all set, as a
/// manual block's mask is.
fn whole_box(bbox: [f32; 4], width: u32, height: u32) -> Option<layers::Grown> {
    let rect = koharu_scene::Rect::covering(
        Rect::new(
            f64::from(bbox[0]),
            f64::from(bbox[1]),
            f64::from(bbox[2]),
            f64::from(bbox[3]),
        ),
        width,
        height,
    )?;
    let pixels = vec![255; rect.width as usize * rect.height as usize];
    Some((rect, pixels))
}

/// The ops putting the layout's parts in place of the page's, but the blocks
/// kept, whose lettering takes no second one. They go where the page's first
/// part is, over what lay under its texts, or on a page with none, over its
/// bottom raster, which repairs to the scan are painted on.
fn ops(
    project: &Project,
    page: PageId,
    layout: &Layout,
    readings: layers::Readings<'_>,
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
        readings,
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
    use koharu_ml::koharu_layout_highres::{Bubble, Kind, Lettering, Mask, Panel};
    use koharu_scene::{Edit, LayerId, Session};
    use serde_json::json;

    use kurbo::Shape as _;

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
            layers::Readings {
                typography: &[None, None],
                kernels: &[None, None],
                masks,
                rescued: &[false, false],
                western: &[None, None],
            },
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
        let warning = "Layout Mixto/Occidental no pudo cargarse (sin modelo); \
                       la detección de Koharu sigue sin la comparación en sombra"
            .to_owned();
        let report = shadow_report(&Err(warning.clone()), &None, &DynamicImage::new_rgb8(1, 1));
        assert_eq!(report.detail, warning);
        assert!(report.boxes.is_none());
    }
    fn empty_mask() -> Mask {
        Mask {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            pixels: Vec::new(),
        }
    }

    fn lettering_at(bbox: [f32; 4]) -> Lettering {
        Lettering {
            kind: Kind::Text,
            score: 0.9,
            bbox,
            mask: empty_mask(),
            bubble: None,
            panel: Some(0),
            room: None,
        }
    }

    fn page_layout() -> Layout {
        Layout {
            width: 400,
            height: 400,
            lettering: vec![
                lettering_at([20.0, 20.0, 100.0, 60.0]),
                lettering_at([220.0, 20.0, 300.0, 60.0]),
            ],
            bubbles: vec![Bubble {
                score: 0.9,
                bbox: [110.0, 10.0, 210.0, 90.0],
                mask: empty_mask(),
                outline: Rect::new(110.0, 10.0, 210.0, 90.0).to_path(0.1),
                lettering: Vec::new(),
                panel: Some(0),
            }],
            panels: vec![Panel {
                score: 0.9,
                bbox: [0.0, 0.0, 400.0, 200.0],
                mask: empty_mask(),
            }],
        }
    }

    fn ogkalu(kind: TextKind, score: f32, bbox: [f32; 4]) -> TextBox {
        TextBox { kind, score, bbox }
    }

    /// An ogkalu text Koharu missed becomes lettering between its
    /// neighbours in western reading order, in its balloon; one
    /// Koharu found, a bubble box, and a duplicate add nothing.
    #[test]
    fn ogkalu_rescues_only_the_texts_koharu_missed() {
        let mut layout = page_layout();
        let rescued = rescue(
            &mut layout,
            &[
                // Koharu's first text, found again.
                ogkalu(TextKind::TextBubble, 0.95, [22.0, 20.0, 102.0, 60.0]),
                // Missed, inside the balloon between the two texts.
                ogkalu(TextKind::TextBubble, 0.9, [130.0, 30.0, 190.0, 70.0]),
                // The same missed text as free text: a duplicate.
                ogkalu(TextKind::TextFree, 0.8, [132.0, 30.0, 192.0, 70.0]),
                // A bubble box never becomes a block.
                ogkalu(TextKind::Bubble, 0.99, [110.0, 10.0, 210.0, 90.0]),
                // Degenerate and off the page.
                ogkalu(TextKind::TextFree, 0.7, [50.0, 300.0, 50.0, 320.0]),
                ogkalu(TextKind::TextFree, 0.7, [500.0, 300.0, 560.0, 340.0]),
            ],
            ReadingOrder::Western,
        );
        assert_eq!(rescued, vec![false, true, false]);
        assert_eq!(layout.lettering.len(), 3);
        assert_eq!(layout.lettering[1].bbox, [130.0, 30.0, 190.0, 70.0]);
        assert_eq!(layout.lettering[1].bubble, Some(0));
        assert_eq!(layout.lettering[1].panel, Some(0));
        assert_eq!(layout.bubbles[0].lettering, vec![1]);
    }

    /// Without ogkalu boxes nothing is rescued and the layout is
    /// Koharu's alone.
    #[test]
    fn no_ogkalu_boxes_rescue_nothing() {
        let mut layout = page_layout();
        let rescued = rescue(&mut layout, &[], ReadingOrder::Western);
        assert_eq!(rescued, vec![false, false]);
        assert_eq!(layout.lettering.len(), 2);
    }

    /// A rescued block lands doubtful, with its ogkalu origin
    /// recorded, beside Koharu's blocks.
    #[test]
    fn a_rescued_block_is_doubtful_with_its_origin() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!([
                {"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}},
                {"op": "add_layer", "page": "$p", "index": 0, "layer": {"kind": "raster"}},
            ]))?,
        })?;
        let mut layout = page_layout();
        let rescued = rescue(
            &mut layout,
            &[ogkalu(
                TextKind::TextBubble,
                0.9,
                [130.0, 30.0, 190.0, 70.0],
            )],
            ReadingOrder::Western,
        );
        let project = session.project();
        let page = project.pages().next().context("a page")?.id;
        let none: Vec<Option<Typography>> = vec![None, None, None];
        let masks = vec![
            None,
            whole_box(layout.lettering[1].bbox, layout.width, layout.height),
            None,
        ];
        let ops = ops(
            &project,
            page,
            &layout,
            layers::Readings {
                typography: &none,
                kernels: &[None, None, None],
                masks,
                rescued: &rescued,
                western: &[None, None, None],
            },
            "test",
        )?;
        session.apply(Edit {
            label: "detect".to_owned(),
            ops,
        })?;
        let project = session.project();
        let blocks = project.blocks(page)?;
        assert_eq!(blocks.len(), 3);
        let doubtful: Vec<_> = blocks.iter().filter(|(_, block)| block.doubtful).collect();
        assert_eq!(doubtful.len(), 1);
        let layer = project
            .page(page)?
            .layers
            .iter()
            .flat_map(|layer| std::iter::once(layer).chain(layer.children.iter()))
            .flat_map(|layer| std::iter::once(layer).chain(layer.children.iter()))
            .find(|layer| layer.id == doubtful[0].0)
            .context("the rescued layer")?;
        assert_eq!(
            layer.attributes["koharu"]["origin"],
            json!("ogkalu"),
            "{:?}",
            layer.attributes
        );
        Ok(())
    }

    fn region(kind: RegionKind, score: f32, bbox: [f32; 4]) -> Region {
        Region {
            kind,
            score,
            bbox,
            mask_pixels: 0,
        }
    }

    /// Fusion classifies and regroups into containers Koharu already
    /// found, creates none, and leaves an ambiguous lettering alone.
    #[test]
    fn fusion_classifies_and_regroups_into_existing_containers() {
        let mut layout = page_layout();
        // The second text sits in the balloon's area but Koharu
        // left it free.
        layout.lettering[1].bbox = [130.0, 20.0, 190.0, 60.0];
        // A third, free lettering the western model reads as a sound
        // effect, and a fourth two regions claim alike.
        layout
            .lettering
            .push(lettering_at([130.0, 120.0, 190.0, 160.0]));
        layout
            .lettering
            .push(lettering_at([240.0, 120.0, 320.0, 160.0]));
        let mut rescued = vec![false; 4];
        let (western, fusion) = fuse(
            &mut layout,
            &[
                // The first text is narration, with no container of
                // its own: classified, not given an invented caption.
                region(RegionKind::Narration, 0.9, [10.0, 10.0, 110.0, 70.0]),
                // The second is dialogue in the balloon Koharu found.
                region(RegionKind::Balloon, 0.9, [115.0, 15.0, 215.0, 95.0]),
                region(RegionKind::Onomatopoeia, 0.9, [120.0, 110.0, 200.0, 170.0]),
                // Alike claims on the fourth: ambiguous.
                region(RegionKind::Narration, 0.9, [230.0, 110.0, 330.0, 170.0]),
                region(RegionKind::Balloon, 0.88, [235.0, 110.0, 335.0, 170.0]),
                // A region holding no text creates nothing.
                region(RegionKind::Narration, 0.9, [10.0, 300.0, 110.0, 360.0]),
            ],
            ReadingOrder::Western,
            &mut rescued,
        );
        assert_eq!(layout.bubbles.len(), 1);
        assert_eq!(layout.panels.len(), 1);
        assert_eq!(
            western
                .iter()
                .map(|found| found.map(|found| found.kind))
                .collect::<Vec<_>>(),
            vec![
                Some(RegionKind::Narration),
                Some(RegionKind::Balloon),
                Some(RegionKind::Onomatopoeia),
                None,
            ]
        );
        // The dialogue text moved into the existing balloon; the
        // narration text stayed free in its panel.
        assert_eq!(layout.lettering[0].bubble, None);
        assert_eq!(layout.lettering[1].bubble, Some(0));
        assert_eq!(layout.lettering[2].kind, Kind::Onomatopoeia);
        assert_eq!(fusion.narration, 1);
        assert_eq!(fusion.dialogue, 1);
        assert_eq!(fusion.sfx, 1);
        assert_eq!(fusion.regrouped, 1);
        assert_eq!(fusion.ambiguous, 1);
        assert_eq!(fusion.without_text, 1);
    }
}
