//! Passing a reference page onto its paired work page: its colour,
//! its texts in the mode each block was given (editable text, the
//! reference's own lettering as pixels, both, or not at all), or
//! colour first and the texts above it. The whole page passes as
//! one edit, so one undo takes it back and the work background is
//! never touched: colour is settings in the reference, generated
//! over the background and under every layer when the page is drawn
//! or exported. A locked block is never written, and a translation
//! that differs from the reference's is kept unless the choice says
//! to use the reference's.

use std::{
    collections::{BTreeMap, HashMap},
    io::Cursor,
    sync::Arc,
};

use anyhow::{Context as _, ensure};
use image::{
    DynamicImage, ExtendedColorType, ImageEncoder as _, RgbaImage, codecs::png::PngEncoder,
};
use koharu_scene::{
    Attributes, Blend, Block, Bounds, CharStyle, Content, Edit, Frame, Hash, Image, Layer, LayerId,
    Mask, NewLayer, Op, PageId, Project, Projection, Raster, Ref, Reference, ReferenceAlignment,
    ReferenceColor, ReferenceTransfer, RichText, Role, Span, Text, TextStyle, Transform, Uuid,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use specta::Type;
use tauri::State;

use super::{
    Result,
    reference::{linked_reference, reference_image},
};
use crate::app::App;

/// How one reference block passes.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferMode {
    /// As editable text, drawn where the work block's lettering goes.
    Editable,
    /// As the reference's own lettering, extracted as a patch.
    Pixels,
    /// Pixels showing, with the editable text kept hidden under them.
    Both,
    /// Not at all.
    Skip,
}

impl TransferMode {
    fn name(self) -> &'static str {
        match self {
            Self::Editable => "editable",
            Self::Pixels => "pixels",
            Self::Both => "both",
            Self::Skip => "skip",
        }
    }
}

/// What a block whose translation already differs does.
#[derive(Clone, Copy, Debug, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConflictChoice {
    KeepMine,
    UseReference,
}

/// One mask-brush dab over a block's lettering, in reference pixels:
/// erasing takes background the extraction dragged along out of the
/// patch, restoring puts lettering back.
#[derive(Clone, Copy, Debug, Deserialize, Type)]
pub struct BrushStroke {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    pub erase: bool,
}

/// One reference block as the interface offers it, with the mode and
/// conflict choice it was given. The texts and bounds are what
/// `read_reference_blocks` answered, echoed back so what passes is
/// what was shown.
#[derive(Clone, Debug, Deserialize, Type)]
pub struct TransferChoice {
    pub text: String,
    pub source_text: String,
    pub role: Role,
    pub bounds: [f64; 4],
    pub mode: TransferMode,
    pub conflict: ConflictChoice,
    pub brush: Vec<BrushStroke>,
    /// The patch layer's name, in the interface's language.
    pub patch_name: String,
}

/// Colour as it passes: how strong, and whether the work page's
/// lines and halftone keep their luminosity under it.
#[derive(Clone, Copy, Debug, Deserialize, Type)]
pub struct ColorChoice {
    pub intensity: f64,
    pub keep_lines: bool,
}

impl ColorChoice {
    fn check(self) -> anyhow::Result<Self> {
        ensure!(
            self.intensity.is_finite() && (0.0..=1.0).contains(&self.intensity),
            "a colour intensity isn't between 0 and 1"
        );
        Ok(self)
    }

    fn entry(self, page: PageId, reference: &str) -> ReferenceColor {
        ReferenceColor {
            page,
            reference: reference.to_owned(),
            intensity: self.intensity,
            keep_lines: self.keep_lines,
            visible: true,
        }
    }
}

/// What a page's transfer did, for its report.
#[derive(Clone, Debug, Default, Serialize, Type)]
pub struct TransferReport {
    pub confidence: f64,
    pub editable: u32,
    pub pixels: u32,
    pub both: u32,
    pub skipped: u32,
    pub locked: u32,
    pub conflicts_kept: u32,
    pub created: u32,
    pub updated: u32,
    pub patch_bytes: u64,
    /// That a pixel patch was enlarged past 1.5×, so it will soften.
    pub sharpness_warning: bool,
    /// Pixel blocks whose lettering sat over art or a gradient.
    pub background_warnings: u32,
    /// That colour passed onto the page, under its texts.
    pub color: bool,
    pub color_intensity: f64,
    pub color_keep_lines: bool,
}

/// Passes reference page `index` onto work `page`, which must pair
/// with it under a confirmed alignment: its colour when `color`
/// says so, its chosen texts, or colour first and texts above it in
/// the same undo step. Nothing passes without an alignment, and a
/// page where every block is skipped, locked, or kept and no colour
/// passes leaves the project as it was.
#[tauri::command]
#[specta::specta]
pub async fn transfer_reference_texts(
    app: State<'_, Arc<App>>,
    page: PageId,
    index: usize,
    choices: Vec<TransferChoice>,
    color: Option<ColorChoice>,
) -> Result<TransferReport> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        ensure!(choices.len() <= 2000, "too many blocks to pass at once");
        let reference = linked_reference(&app)?;
        let name = reference
            .pages
            .get(index)
            .with_context(|| format!("the reference has no page {}", index + 1))?
            .clone();
        let alignment = reference
            .alignments
            .iter()
            .find(|alignment| alignment.page == page && alignment.reference == name)
            .context("confirm the alignment before passing texts")?
            .clone();
        let image = reference_image(&app, index)?;
        let session = app.session()?;
        let (project, page_number) = {
            let session = session.lock();
            let project = session.project();
            let number = project
                .pages()
                .position(|candidate| candidate.id == page)
                .context("the page is gone")?
                + 1;
            (project, number)
        };
        let (edit, report) = build_transfer(
            &project,
            page,
            page_number,
            &alignment,
            &name,
            &choices,
            color.map(ColorChoice::check).transpose()?,
            &image,
        )?;
        if let Some(edit) = edit {
            app.edit(edit)?;
        }
        Ok::<_, anyhow::Error>(report)
    })
    .await??)
}

/// One page of a batch, with the choices its reading produced: the
/// interface reads each eligible page in order (progress and a safe
/// cancel live there, before anything is applied), then the batch
/// passes them all as one edit.
#[derive(Clone, Debug, Deserialize, Type)]
pub struct BatchPageChoice {
    pub page: PageId,
    pub index: usize,
    pub choices: Vec<TransferChoice>,
}

/// What one page of a batch did.
#[derive(Clone, Debug, Serialize, Type)]
pub struct BatchPageReport {
    pub page_number: usize,
    pub reference: String,
    pub report: TransferReport,
}

/// What a batch did, and how the whole pairing stood when it ran:
/// green ready, amber to review, red excluded, and the pages with no
/// pair, no confirmed alignment, or a transfer already passed.
#[derive(Clone, Debug, Default, Serialize, Type)]
pub struct BatchTransferReport {
    pub pages: Vec<BatchPageReport>,
    pub passed_pages: u32,
    pub green: u32,
    pub amber: u32,
    pub red: u32,
    pub unpaired: u32,
    pub unaligned: u32,
    pub already_passed: u32,
    pub editable: u32,
    pub pixels: u32,
    pub both: u32,
    pub skipped: u32,
    pub locked: u32,
    pub conflicts_kept: u32,
    pub created: u32,
    pub updated: u32,
    pub patch_bytes: u64,
    pub sharpness_warning: bool,
    pub background_warnings: u32,
    /// Pages colour passed onto, under their texts where both went.
    pub color_pages: u32,
}

/// Passes the batch's pages in project order as one edit, so one undo
/// takes the whole batch back and a failure anywhere applies nothing.
/// Green pages (confidence at least 95) pass; amber (80–94) only when
/// `include_amber` says they were reviewed; red, unpaired, unaligned,
/// and already-passed pages are refused, whatever was asked. Colour
/// passes with the texts, or alone where a page's choices are empty
/// because its texts already passed. Locked blocks are never
/// written and a differing translation is kept, as page by page.
#[tauri::command]
#[specta::specta]
pub async fn transfer_reference_batch(
    app: State<'_, Arc<App>>,
    pages: Vec<BatchPageChoice>,
    include_amber: bool,
    color: Option<ColorChoice>,
) -> Result<BatchTransferReport> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        ensure!(!pages.is_empty(), "no pages to pass in batch");
        ensure!(pages.len() <= 2000, "too many pages to pass at once");
        ensure!(
            pages.iter().map(|page| page.choices.len()).sum::<usize>() <= 20_000,
            "too many blocks to pass at once"
        );
        let reference = linked_reference(&app)?;
        let project = {
            let session = app.session()?;
            let session = session.lock();
            session.project()
        };
        let color = color.map(ColorChoice::check).transpose()?;
        let (edit, report) = build_batch(
            &project,
            &reference,
            &pages,
            include_amber,
            color,
            |index| reference_image(&app, index),
        )?;
        if let Some(edit) = edit {
            app.edit(edit)?;
        }
        Ok::<_, anyhow::Error>(report)
    })
    .await??)
}

/// How one work page stands for the batch.
#[derive(Clone, Copy, PartialEq, Eq)]
enum BatchState {
    Green,
    Amber,
    Red,
    Unpaired,
    Unaligned,
    Passed,
}

/// A work page's batch state, with its paired reference page's name
/// and confirmed alignment where it has them. A page has passed
/// when everything the batch would pass already has: its texts,
/// its colour, or both.
fn batch_state(
    reference: &Reference,
    position: usize,
    page: PageId,
    want_texts: bool,
    want_color: bool,
) -> (BatchState, Option<(String, ReferenceAlignment)>) {
    let index = position as i64 + i64::from(reference.offset);
    let Some(name) = usize::try_from(index)
        .ok()
        .and_then(|index| reference.pages.get(index))
    else {
        return (BatchState::Unpaired, None);
    };
    let texts_passed = reference
        .transfers
        .iter()
        .any(|transfer| transfer.page == page && &transfer.reference == name);
    let color_passed = reference
        .colors
        .iter()
        .any(|color| color.page == page && &color.reference == name && color.visible);
    if (!want_texts || texts_passed) && (!want_color || color_passed) {
        return (BatchState::Passed, None);
    }
    let Some(alignment) = reference
        .alignments
        .iter()
        .find(|alignment| alignment.page == page && &alignment.reference == name)
    else {
        return (BatchState::Unaligned, None);
    };
    let state = if alignment.confidence >= 95.0 {
        BatchState::Green
    } else if alignment.confidence >= 80.0 {
        BatchState::Amber
    } else {
        BatchState::Red
    };
    (state, Some((name.clone(), alignment.clone())))
}

/// The batch's one edit and its report; no edit when nothing passes.
/// Each page passes through the same building the single-page command
/// uses, against the project as it stands, so pages never see each
/// other's blocks.
fn build_batch(
    project: &Project,
    reference: &Reference,
    requested: &[BatchPageChoice],
    include_amber: bool,
    color: Option<ColorChoice>,
    image: impl Fn(usize) -> anyhow::Result<DynamicImage>,
) -> anyhow::Result<(Option<Edit>, BatchTransferReport)> {
    // Colour alone asks no texts of any page; with texts, a page
    // whose choices are empty is one whose texts already passed.
    let want_texts = color.is_none() || requested.iter().any(|page| !page.choices.is_empty());
    let want_color = color.is_some();
    let positions: HashMap<PageId, usize> = project
        .pages()
        .enumerate()
        .map(|(position, page)| (page.id, position))
        .collect();
    let mut report = BatchTransferReport::default();
    for page in project.pages() {
        match batch_state(
            reference,
            positions[&page.id],
            page.id,
            want_texts,
            want_color,
        )
        .0
        {
            BatchState::Green => report.green += 1,
            BatchState::Amber => report.amber += 1,
            BatchState::Red => report.red += 1,
            BatchState::Unpaired => report.unpaired += 1,
            BatchState::Unaligned => report.unaligned += 1,
            BatchState::Passed => report.already_passed += 1,
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut ordered: Vec<&BatchPageChoice> = requested.iter().collect();
    for held in &ordered {
        ensure!(seen.insert(held.page), "a page is in the batch twice");
        let position = *positions.get(&held.page).context("the page is gone")?;
        ensure!(
            position as i64 + i64::from(reference.offset) == held.index as i64,
            "the page doesn't pair with that reference page"
        );
        match batch_state(reference, position, held.page, want_texts, want_color).0 {
            BatchState::Green => {}
            BatchState::Amber if include_amber => {}
            BatchState::Amber => {
                anyhow::bail!("amber pages pass only when included after review")
            }
            BatchState::Red => anyhow::bail!("red pages stay out of the batch"),
            BatchState::Unpaired => anyhow::bail!("a page with no pair can't pass"),
            BatchState::Unaligned => {
                anyhow::bail!("confirm the alignment before passing texts")
            }
            BatchState::Passed => anyhow::bail!("the page already passed"),
        }
    }
    ordered.sort_by_key(|held| positions[&held.page]);
    let mut ops: Vec<Op> = Vec::new();
    let mut passed: Vec<ReferenceTransfer> = Vec::new();
    let mut colored: Vec<ReferenceColor> = Vec::new();
    for held in ordered {
        let position = positions[&held.page];
        let (_, paired) = batch_state(reference, position, held.page, want_texts, want_color);
        let (name, alignment) = paired.context("confirm the alignment before passing texts")?;
        let (page_ops, page_report) = build_page_ops(
            project,
            held.page,
            &alignment,
            &name,
            &held.choices,
            &image(held.index)?,
        )?;
        report.editable += page_report.editable;
        report.pixels += page_report.pixels;
        report.both += page_report.both;
        report.skipped += page_report.skipped;
        report.locked += page_report.locked;
        report.conflicts_kept += page_report.conflicts_kept;
        report.created += page_report.created;
        report.updated += page_report.updated;
        report.patch_bytes += page_report.patch_bytes;
        report.sharpness_warning |= page_report.sharpness_warning;
        report.background_warnings += page_report.background_warnings;
        let mut page_report = page_report;
        if let Some(color) = color {
            page_report.color = true;
            page_report.color_intensity = color.intensity;
            page_report.color_keep_lines = color.keep_lines;
            report.color_pages += 1;
            colored.push(color.entry(held.page, &name));
        }
        if page_report.editable + page_report.pixels + page_report.both > 0 || page_report.color {
            report.passed_pages += 1;
            if page_report.editable + page_report.pixels + page_report.both > 0 {
                passed.push(ReferenceTransfer {
                    page: held.page,
                    reference: name.clone(),
                    confidence: page_report.confidence,
                    editable: page_report.editable,
                    pixels: page_report.pixels,
                    both: page_report.both,
                    skipped: page_report.skipped,
                    locked: page_report.locked,
                    conflicts_kept: page_report.conflicts_kept,
                    patch_bytes: page_report.patch_bytes,
                });
            }
            ops.extend(page_ops);
        }
        report.pages.push(BatchPageReport {
            page_number: position + 1,
            reference: name,
            report: page_report,
        });
    }
    if passed.is_empty() && colored.is_empty() {
        return Ok((None, report));
    }
    // The stage is on once texts pass, and every passed page's report
    // is kept with the reference, in the same undo step as the batch.
    let mut reference = project
        .meta()
        .reference
        .clone()
        .context("the project has no reference")?;
    reference.enabled = true;
    reference
        .transfers
        .retain(|transfer| !passed.iter().any(|held| held.page == transfer.page));
    reference.transfers.extend(passed);
    reference
        .colors
        .retain(|held| !colored.iter().any(|color| color.page == held.page));
    reference.colors.extend(colored);
    ops.push(Op::UpdateMeta {
        patch: json!({ "reference": serde_json::to_value(&reference)? }),
    });
    Ok((
        Some(Edit {
            label: "transfer_batch".to_owned(),
            ops,
        }),
        report,
    ))
}

/// A work block as matching sees it.
struct Target {
    id: LayerId,
    bounds: [f64; 4],
    locked: bool,
    translation: String,
}

/// The edit passing `choices` onto `page`, and its report; no edit
/// when nothing passes.
fn build_transfer(
    project: &Project,
    page_id: PageId,
    page_number: usize,
    alignment: &ReferenceAlignment,
    reference_name: &str,
    choices: &[TransferChoice],
    color: Option<ColorChoice>,
    image: &DynamicImage,
) -> anyhow::Result<(Option<Edit>, TransferReport)> {
    let (mut ops, mut report) =
        build_page_ops(project, page_id, alignment, reference_name, choices, image)?;
    if let Some(color) = color {
        report.color = true;
        report.color_intensity = color.intensity;
        report.color_keep_lines = color.keep_lines;
    }
    if report.editable + report.pixels + report.both == 0 && !report.color {
        return Ok((None, report));
    }
    // The stage is on once texts pass, and the page's report is kept
    // with the reference, in the same undo step.
    let mut reference = project
        .meta()
        .reference
        .clone()
        .context("the project has no reference")?;
    reference.enabled = true;
    if let Some(color) = color {
        reference.colors.retain(|held| held.page != page_id);
        reference.colors.push(color.entry(page_id, reference_name));
    }
    if report.editable + report.pixels + report.both > 0 {
        reference
            .transfers
            .retain(|transfer| transfer.page != page_id);
        reference.transfers.push(ReferenceTransfer {
            page: page_id,
            reference: reference_name.to_owned(),
            confidence: report.confidence,
            editable: report.editable,
            pixels: report.pixels,
            both: report.both,
            skipped: report.skipped,
            locked: report.locked,
            conflicts_kept: report.conflicts_kept,
            patch_bytes: report.patch_bytes,
        });
    }
    ops.push(Op::UpdateMeta {
        patch: json!({ "reference": serde_json::to_value(&reference)? }),
    });
    Ok((
        Some(Edit {
            label: format!("transfer_texts@{page_number}"),
            ops,
        }),
        report,
    ))
}

/// The ops passing `choices` onto `page`, and their report; no ops
/// when nothing passes. The caller adds the reference's report and
/// the undo label, once for a page or once for a whole batch.
fn build_page_ops(
    project: &Project,
    page_id: PageId,
    alignment: &ReferenceAlignment,
    reference_name: &str,
    choices: &[TransferChoice],
    image: &DynamicImage,
) -> anyhow::Result<(Vec<Op>, TransferReport)> {
    let page = project.page(page_id)?;
    let work = [f64::from(page.size.width), f64::from(page.size.height)];
    let reference_size = [f64::from(image.width()), f64::from(image.height())];
    let homography = Projection::rect_onto(
        kurbo::Rect::new(0.0, 0.0, 1.0, 1.0),
        alignment
            .corners
            .map(|[x, y]| kurbo::Point::new(x * work[0], y * work[1])),
    )
    .context("the confirmed alignment can't place the reference")?;
    let targets: Vec<Target> = project
        .blocks(page_id)?
        .into_iter()
        .map(|(id, block)| Target {
            id,
            bounds: block_bounds(block),
            locked: project.locked_at(id).is_some(),
            translation: block
                .translation
                .as_ref()
                .map(|text| text.content.text())
                .unwrap_or_default(),
        })
        .collect();
    let patches = existing_patches(project, page_id);
    let mapped: Vec<[f64; 4]> = choices
        .iter()
        .map(|choice| mapped_bounds(&homography, choice.bounds, reference_size))
        .collect();
    let matched = match_blocks(&mapped, &targets);

    let mut report = TransferReport {
        confidence: alignment.confidence,
        sharpness_warning: work[0] > reference_size[0] * 1.5
            && choices
                .iter()
                .any(|choice| matches!(choice.mode, TransferMode::Pixels | TransferMode::Both)),
        ..TransferReport::default()
    };
    let mut ops: Vec<Op> = Vec::new();
    let mut next_index = page.layers.len();
    for (at, choice) in choices.iter().enumerate() {
        if choice.mode == TransferMode::Skip || choice.text.trim().is_empty() {
            report.skipped += 1;
            continue;
        }
        ensure!(
            choice.bounds.iter().all(|value| value.is_finite())
                && choice.bounds[2] > 0.0
                && choice.bounds[3] > 0.0,
            "a block's bounds aren't a box"
        );
        let target = matched[at].map(|target| &targets[target]);
        if let Some(target) = target {
            if target.locked {
                report.locked += 1;
                continue;
            }
            let differs = !target.translation.trim().is_empty()
                && normalized(&target.translation) != normalized(&choice.text);
            if differs && choice.conflict == ConflictChoice::KeepMine {
                report.conflicts_kept += 1;
                continue;
            }
            // An earlier patch of this block is replaced, or taken away
            // when the text passes editable; a locked patch holds the
            // block as a lock does.
            if patches
                .get(&target.id)
                .is_some_and(|held| held.iter().any(|(_, locked, _)| *locked))
            {
                report.locked += 1;
                continue;
            }
        }
        let patch = match choice.mode {
            TransferMode::Pixels | TransferMode::Both => {
                match extract_patch(image, choice, &homography, reference_size) {
                    Some(patch) => Some(patch),
                    None => {
                        report.skipped += 1;
                        continue;
                    }
                }
            }
            _ => None,
        };
        if let Some(patch) = &patch {
            report.patch_bytes += patch.png.len() as u64;
            if patch.background_drag {
                report.background_warnings += 1;
            }
        }
        let block_id = match target {
            Some(target) => {
                report.updated += 1;
                if matches!(choice.mode, TransferMode::Editable | TransferMode::Both) {
                    ops.push(Op::SetText {
                        layer: Ref::from(target.id),
                        text: choice.text.clone(),
                    });
                }
                ops.push(Op::UpdateLayer {
                    layer: Ref::from(target.id),
                    patch: json!({
                        "approved": false,
                        "doubtful": false,
                        "translation_hidden": choice.mode != TransferMode::Editable,
                    }),
                });
                if let Some(held) = patches.get(&target.id) {
                    for (patch_id, _, top_level) in held {
                        ops.push(Op::RemoveLayer {
                            layer: Ref::from(*patch_id),
                        });
                        if *top_level {
                            next_index = next_index.saturating_sub(1);
                        }
                    }
                }
                target.id
            }
            None => {
                report.created += 1;
                let id = LayerId(Uuid::now_v7());
                ops.push(Op::AddLayer {
                    id: Some(Ref::from(id)),
                    page: Ref::from(page_id),
                    parent: None,
                    index: next_index,
                    layer: Box::new(new_block(choice, mapped[at])),
                });
                next_index += 1;
                id
            }
        };
        ops.push(Op::SetAttribute {
            layer: Ref::from(block_id),
            namespace: "reference".to_owned(),
            key: "mode".to_owned(),
            value: Some(json!(choice.mode.name())),
        });
        ops.push(Op::SetAttribute {
            layer: Ref::from(block_id),
            namespace: "reference".to_owned(),
            key: "page".to_owned(),
            value: Some(json!(reference_name)),
        });
        if let Some(patch) = patch {
            let file = Hash::of(&patch.png);
            ops.push(Op::AddFile { bytes: patch.png });
            ops.push(Op::AddLayer {
                id: Some(Ref::from(LayerId(Uuid::now_v7()))),
                page: Ref::from(page_id),
                parent: None,
                index: next_index,
                layer: Box::new(NewLayer {
                    name: choice.patch_name.clone(),
                    visible: true,
                    locked: false,
                    opacity: Default::default(),
                    blend: None,
                    attributes: BTreeMap::from([(
                        "reference".to_owned(),
                        BTreeMap::from([
                            ("block".to_owned(), json!(block_id.to_string())),
                            ("mode".to_owned(), json!(choice.mode.name())),
                            ("page".to_owned(), json!(reference_name)),
                        ]),
                    )]),
                    content: Content::Image(Image {
                        file,
                        transform: Transform([[1.0, 0.0, patch.x], [0.0, 1.0, patch.y]]),
                    }),
                }),
            });
            next_index += 1;
        }
        match choice.mode {
            TransferMode::Editable => report.editable += 1,
            TransferMode::Pixels => report.pixels += 1,
            TransferMode::Both => report.both += 1,
            TransferMode::Skip => unreachable!("skipped above"),
        }
    }
    if report.editable + report.pixels + report.both == 0 {
        return Ok((Vec::new(), report));
    }
    Ok((ops, report))
}

/// A new block for a reference text no work block matched: its source
/// is the original the reference kept, or empty where only the
/// lettering was read, and its translation is the lettering unless
/// only pixels pass.
fn new_block(choice: &TransferChoice, bounds: [f64; 4]) -> NewLayer {
    let frame = Frame::Box {
        bounds: Bounds {
            x: bounds[0],
            y: bounds[1],
            width: bounds[2].max(1.0),
            height: bounds[3].max(1.0),
        },
        fit: Default::default(),
        anchor: Default::default(),
    };
    let lines = choice.text.lines().count().max(1) as f64;
    let style = TextStyle {
        chars: CharStyle {
            size: Some((bounds[3] / lines * 0.8).clamp(6.0, 400.0)),
            ..CharStyle::default()
        },
        ..TextStyle::default()
    };
    let lettering = |words: &str| Text {
        content: RichText(vec![Span {
            insert: words.to_owned(),
            attributes: Default::default(),
            ruby: None,
        }]),
        style: style.clone(),
        frame: frame.clone(),
        ..Text::default()
    };
    let source = if !choice.source_text.trim().is_empty()
        && normalized(&choice.source_text) != normalized(&choice.text)
    {
        choice.source_text.clone()
    } else {
        String::new()
    };
    NewLayer {
        name: String::new(),
        visible: true,
        locked: false,
        opacity: Default::default(),
        blend: None,
        attributes: Attributes::new(),
        content: Content::Block(Box::new(Block {
            role: choice.role,
            source: lettering(&source),
            translation: (choice.mode != TransferMode::Pixels).then(|| lettering(&choice.text)),
            approved: false,
            doubtful: false,
            alternatives: Vec::new(),
            translation_hidden: choice.mode == TransferMode::Both,
            mask: part(Mask::default()),
            cleanup: part(Raster::default()),
        })),
    }
}

/// A block's part layer, empty and showing, as a new block gets it.
fn part<C>(content: C) -> Layer<C> {
    Layer {
        id: LayerId(Uuid::now_v7()),
        name: String::new(),
        visible: true,
        locked: false,
        opacity: Default::default(),
        blend: Blend::Normal,
        attributes: Attributes::new(),
        content,
        children: Vec::new(),
    }
}

/// Where a work block's lettering sits: its translation's frame, or
/// its source's where it has none.
fn block_bounds(block: &Block) -> [f64; 4] {
    let text = block.translation.as_ref().unwrap_or(&block.source);
    match text.bounds() {
        Some(rect) => [rect.x0, rect.y0, rect.width(), rect.height()],
        None => {
            let origin = text
                .transform
                .map(kurbo::Point::ZERO)
                .unwrap_or(kurbo::Point::ZERO);
            [origin.x, origin.y, 1.0, 1.0]
        }
    }
}

/// The patches an earlier transfer left, by the block each is linked
/// to: each patch's layer, whether it or a layer above it is locked,
/// and whether it sits at the page's top level.
type Patches = HashMap<LayerId, Vec<(LayerId, bool, bool)>>;

fn existing_patches(project: &Project, page_id: PageId) -> Patches {
    let mut patches = Patches::new();
    if let Ok(page) = project.page(page_id) {
        fn walk(layers: &[Layer], locked_above: bool, top_level: bool, patches: &mut Patches) {
            for layer in layers {
                let locked = locked_above || layer.locked;
                if matches!(layer.content, Content::Image(_))
                    && let Some(block) = layer
                        .attributes
                        .get("reference")
                        .and_then(|held| held.get("block"))
                        .and_then(Value::as_str)
                        .and_then(|block| block.parse::<Uuid>().ok())
                {
                    patches
                        .entry(LayerId(block))
                        .or_default()
                        .push((layer.id, locked, top_level));
                }
                walk(&layer.children, locked, false, patches);
            }
        }
        walk(&page.layers, false, true, &mut patches);
    }
    patches
}

/// `bounds` on the reference page, as the box it lands in on the work
/// page under the confirmed alignment.
fn mapped_bounds(homography: &Projection, bounds: [f64; 4], reference_size: [f64; 2]) -> [f64; 4] {
    let corners = [
        [bounds[0], bounds[1]],
        [bounds[0] + bounds[2], bounds[1]],
        [bounds[0] + bounds[2], bounds[1] + bounds[3]],
        [bounds[0], bounds[1] + bounds[3]],
    ]
    .map(|[x, y]| {
        homography
            .map(kurbo::Point::new(
                x / reference_size[0],
                y / reference_size[1],
            ))
            .unwrap_or(kurbo::Point::ZERO)
    });
    let x0 = corners
        .iter()
        .map(|corner| corner.x)
        .fold(f64::MAX, f64::min);
    let y0 = corners
        .iter()
        .map(|corner| corner.y)
        .fold(f64::MAX, f64::min);
    let x1 = corners
        .iter()
        .map(|corner| corner.x)
        .fold(f64::MIN, f64::max);
    let y1 = corners
        .iter()
        .map(|corner| corner.y)
        .fold(f64::MIN, f64::max);
    [x0, y0, (x1 - x0).max(1.0), (y1 - y0).max(1.0)]
}

/// Each mapped reference box's work block: the best overlap first, a
/// centre near enough where the editions lettered the same balloon
/// differently, and none where nothing is near. One work block takes
/// one reference block.
fn match_blocks(mapped: &[[f64; 4]], targets: &[Target]) -> Vec<Option<usize>> {
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    for (at, bounds) in mapped.iter().enumerate() {
        for (target, held) in targets.iter().enumerate() {
            let overlap = iou(bounds, &held.bounds);
            let centre = centre_distance(bounds, &held.bounds);
            let near = centre <= bounds[2].max(bounds[3]) * 0.75;
            if overlap >= 0.03 || near {
                // Overlap decides; nearness only breaks its ties.
                pairs.push((overlap - centre / 100_000.0, at, target));
            }
        }
    }
    pairs.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut matched = vec![None; mapped.len()];
    let mut taken = vec![false; targets.len()];
    for (_, at, target) in pairs {
        if matched[at].is_none() && !taken[target] {
            matched[at] = Some(target);
            taken[target] = true;
        }
    }
    matched
}

fn iou(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    let x0 = a[0].max(b[0]);
    let y0 = a[1].max(b[1]);
    let x1 = (a[0] + a[2]).min(b[0] + b[2]);
    let y1 = (a[1] + a[3]).min(b[1] + b[3]);
    let shared = (x1 - x0).max(0.0) * (y1 - y0).max(0.0);
    let whole = a[2] * a[3] + b[2] * b[3] - shared;
    if whole <= 0.0 { 0.0 } else { shared / whole }
}

fn centre_distance(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    let dx = a[0] + a[2] / 2.0 - (b[0] + b[2] / 2.0);
    let dy = a[1] + a[3] / 2.0 - (b[1] + b[3] / 2.0);
    dx.hypot(dy)
}

fn normalized(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// A passed patch: its PNG, where it lands on the work page, and
/// whether its lettering sat over art.
struct Patch {
    png: Vec<u8>,
    x: f64,
    y: f64,
    background_drag: bool,
}

/// The lettering inside `choice`'s bounds as a patch on the work
/// page: only the letters, with a soft alpha from how far each pixel
/// stands from the background around them and the background taken
/// back out of the edge colours, warped by the alignment. The mask
/// brush's dabs erase or restore before the warp. `None` where no
/// lettering survives, so nothing invisible passes.
fn extract_patch(
    image: &DynamicImage,
    choice: &TransferChoice,
    homography: &Projection,
    reference_size: [f64; 2],
) -> Option<Patch> {
    let rgba = image.to_rgba8();
    let pad = (choice.bounds[2].max(choice.bounds[3]) * 0.04).clamp(3.0, 24.0);
    let x0 = (choice.bounds[0] - pad).floor().max(0.0) as u32;
    let y0 = (choice.bounds[1] - pad).floor().max(0.0) as u32;
    let x1 = ((choice.bounds[0] + choice.bounds[2] + pad).ceil() as u32).min(rgba.width());
    let y1 = ((choice.bounds[1] + choice.bounds[3] + pad).ceil() as u32).min(rgba.height());
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let (width, height) = (x1 - x0, y1 - y0);
    let background = border_background(&rgba, x0, y0, x1, y1);
    let drag = background_drag(image, choice.bounds);
    // The crop with its alpha, and the alpha the brush restores to.
    let mut crop = RgbaImage::new(width, height);
    let mut alpha = vec![0.0f64; (width * height) as usize];
    for y in 0..height {
        for x in 0..width {
            let pixel = rgba.get_pixel(x0 + x, y0 + y).0;
            let distance = colour_distance(pixel, background);
            let held = ((distance - 14.0) / 66.0).clamp(0.0, 1.0);
            alpha[(y * width + x) as usize] = held;
            let mut out = [0u8; 4];
            for ((out_channel, pixel_channel), background_channel) in
                out[..3].iter_mut().zip(&pixel[..3]).zip(&background)
            {
                // Decontaminate: undo the background the soft edge mixed in.
                let value = if held > 0.03 {
                    (f64::from(*pixel_channel) - (1.0 - held) * background_channel) / held
                } else {
                    f64::from(*pixel_channel)
                };
                *out_channel = value.clamp(0.0, 255.0) as u8;
            }
            out[3] = (held * 255.0) as u8;
            crop.put_pixel(x, y, image::Rgba(out));
        }
    }
    let computed = alpha.clone();
    for stroke in &choice.brush {
        if !stroke.x.is_finite() || !stroke.y.is_finite() || stroke.radius <= 0.0 {
            continue;
        }
        let radius = stroke.radius.min(512.0);
        let cx = stroke.x - f64::from(x0);
        let cy = stroke.y - f64::from(y0);
        let (from_x, to_x) = (
            (cx - radius).floor().max(0.0) as u32,
            ((cx + radius).ceil() as u32).min(width),
        );
        let (from_y, to_y) = (
            (cy - radius).floor().max(0.0) as u32,
            ((cy + radius).ceil() as u32).min(height),
        );
        for y in from_y..to_y {
            for x in from_x..to_x {
                let distance = (f64::from(x) - cx).hypot(f64::from(y) - cy) / radius;
                if distance >= 1.0 {
                    continue;
                }
                let falloff = 1.0 - distance * distance;
                let at = (y * width + x) as usize;
                alpha[at] = if stroke.erase {
                    alpha[at] * (1.0 - falloff)
                } else {
                    alpha[at] + (computed[at] - alpha[at]) * falloff
                };
            }
        }
    }
    for (at, held) in alpha.iter().enumerate() {
        let x = at as u32 % width;
        let y = at as u32 / width;
        crop.get_pixel_mut(x, y).0[3] = (held * 255.0) as u8;
    }
    if alpha.iter().all(|held| *held < 0.03) {
        return None;
    }
    // Warp the crop onto the work page: each work pixel reads the
    // reference through the alignment's inverse, premultiplied so the
    // soft edge keeps its colour.
    let inverse = homography.inverse()?;
    let landed = mapped_bounds(
        homography,
        [
            f64::from(x0),
            f64::from(y0),
            f64::from(width),
            f64::from(height),
        ],
        reference_size,
    );
    let (out_x, out_y) = (landed[0].floor(), landed[1].floor());
    let out_width = (landed[2].ceil() as u32).clamp(1, 16_384);
    let out_height = (landed[3].ceil() as u32).clamp(1, 16_384);
    let mut out = RgbaImage::new(out_width, out_height);
    for y in 0..out_height {
        for x in 0..out_width {
            let point = inverse.map(kurbo::Point::new(
                out_x + f64::from(x) + 0.5,
                out_y + f64::from(y) + 0.5,
            ))?;
            let sample = sample_premultiplied(
                &crop,
                point.x * reference_size[0] - f64::from(x0) - 0.5,
                point.y * reference_size[1] - f64::from(y0) - 0.5,
            );
            out.put_pixel(x, y, image::Rgba(sample));
        }
    }
    let mut png = Vec::new();
    PngEncoder::new(Cursor::new(&mut png))
        .write_image(
            out.as_raw(),
            out.width(),
            out.height(),
            ExtendedColorType::Rgba8,
        )
        .ok()?;
    Some(Patch {
        png,
        x: out_x,
        y: out_y,
        background_drag: drag,
    })
}

/// Bilinear RGBA at fractional crop coordinates, premultiplied.
pub(crate) fn sample_premultiplied(crop: &RgbaImage, x: f64, y: f64) -> [u8; 4] {
    if x < -1.0 || y < -1.0 || x > f64::from(crop.width()) || y > f64::from(crop.height()) {
        return [0, 0, 0, 0];
    }
    let x0 = x.floor();
    let y0 = y.floor();
    let (fx, fy) = (x - x0, y - y0);
    let mut held = [0.0f64; 4];
    for (dx, dy, weight) in [
        (0.0, 0.0, (1.0 - fx) * (1.0 - fy)),
        (1.0, 0.0, fx * (1.0 - fy)),
        (0.0, 1.0, (1.0 - fx) * fy),
        (1.0, 1.0, fx * fy),
    ] {
        let px = x0 + dx;
        let py = y0 + dy;
        if px < 0.0 || py < 0.0 || px >= f64::from(crop.width()) || py >= f64::from(crop.height()) {
            continue;
        }
        let pixel = crop.get_pixel(px as u32, py as u32).0;
        let alpha = f64::from(pixel[3]) / 255.0;
        for (held_channel, pixel_channel) in held[..3].iter_mut().zip(&pixel[..3]) {
            *held_channel += f64::from(*pixel_channel) * alpha * weight;
        }
        held[3] += alpha * weight;
    }
    if held[3] <= 0.003 {
        return [0, 0, 0, 0];
    }
    [
        (held[0] / held[3]).clamp(0.0, 255.0) as u8,
        (held[1] / held[3]).clamp(0.0, 255.0) as u8,
        (held[2] / held[3]).clamp(0.0, 255.0) as u8,
        (held[3] * 255.0).clamp(0.0, 255.0) as u8,
    ]
}

/// The background around a crop: the median colour of its border,
/// which a balloon's paper or a caption box's fill gives.
fn border_background(image: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut channels: [Vec<u8>; 3] = Default::default();
    let mut take = |x: u32, y: u32| {
        let pixel = image.get_pixel(x, y).0;
        for (channel, value) in channels.iter_mut().zip(&pixel[..3]) {
            channel.push(*value);
        }
    };
    for x in x0..x1 {
        take(x, y0);
        take(x, y1 - 1);
    }
    for y in y0..y1 {
        take(x0, y);
        take(x1 - 1, y);
    }
    channels.map(|mut held| {
        held.sort_unstable();
        f64::from(held.get(held.len() / 2).copied().unwrap_or(255))
    })
}

/// Whether the lettering in `bounds` sits over art or a gradient: its
/// border is far from one background colour, so extracted pixels may
/// drag some of it along and the mask brush earns its keep.
pub(crate) fn background_drag(image: &DynamicImage, bounds: [f64; 4]) -> bool {
    let rgba = image.to_rgba8();
    let x0 = bounds[0].floor().max(0.0) as u32;
    let y0 = bounds[1].floor().max(0.0) as u32;
    let x1 = ((bounds[0] + bounds[2]).ceil() as u32).min(rgba.width());
    let y1 = ((bounds[1] + bounds[3]).ceil() as u32).min(rgba.height());
    if x1 <= x0 + 1 || y1 <= y0 + 1 {
        return false;
    }
    let background = border_background(&rgba, x0, y0, x1, y1);
    let (mut far, mut whole) = (0usize, 0usize);
    let mut judge = |x: u32, y: u32| {
        whole += 1;
        if colour_distance(rgba.get_pixel(x, y).0, background) > 42.0 {
            far += 1;
        }
    };
    for x in x0..x1 {
        judge(x, y0);
        judge(x, y1 - 1);
    }
    for y in y0..y1 {
        judge(x0, y);
        judge(x1 - 1, y);
    }
    whole > 0 && far as f64 / whole as f64 > 0.18
}

fn colour_distance(pixel: [u8; 4], background: [f64; 3]) -> f64 {
    pixel[..3]
        .iter()
        .zip(&background)
        .map(|(pixel, background)| {
            let held = f64::from(*pixel) - background;
            held * held
        })
        .sum::<f64>()
        .sqrt()
}

#[cfg(test)]
mod tests {
    use image::{GrayImage, Luma};
    use koharu_scene::{Meta, Reference, Session};
    use serde_json::json;

    use super::*;

    fn choice(
        text: &str,
        bounds: [f64; 4],
        mode: TransferMode,
        conflict: ConflictChoice,
    ) -> TransferChoice {
        TransferChoice {
            text: text.to_owned(),
            source_text: String::new(),
            role: Role::Text,
            bounds,
            mode,
            conflict,
            brush: Vec::new(),
            patch_name: "Píxeles".to_owned(),
        }
    }

    /// A white page with black letter-like blocks at (40,40)-(80,70)
    /// and (40,160)-(80,190), where the page test's blocks sit.
    fn lettered() -> DynamicImage {
        let mut image = GrayImage::from_pixel(200, 300, Luma([255]));
        for y in (40..70).chain(160..190) {
            for x in 40..80 {
                image.put_pixel(x, y, Luma([0]));
            }
        }
        DynamicImage::ImageLuma8(image)
    }

    #[test]
    fn a_patch_holds_only_the_letters_with_soft_alpha() {
        let homography =
            Projection::rect_onto(kurbo::Rect::new(0.0, 0.0, 1.0, 1.0), identity_corners())
                .unwrap();
        let held = choice(
            "¡BOOM!",
            [40.0, 40.0, 40.0, 30.0],
            TransferMode::Pixels,
            ConflictChoice::KeepMine,
        );
        let patch = extract_patch(&lettered(), &held, &homography, [200.0, 300.0]).unwrap();
        let decoded = image::load_from_memory(&patch.png).unwrap().to_rgba8();
        // The corner is paper, taken away; the middle is the letter.
        assert_eq!(decoded.get_pixel(0, 0).0[3], 0);
        let centre = decoded
            .get_pixel(decoded.width() / 2, decoded.height() / 2)
            .0;
        assert!(centre[3] > 240 && centre[0] < 20, "{centre:?}");
        assert!(!patch.background_drag);
    }

    #[test]
    fn the_mask_brush_erases_and_restores() {
        let homography =
            Projection::rect_onto(kurbo::Rect::new(0.0, 0.0, 1.0, 1.0), identity_corners())
                .unwrap();
        let mut held = choice(
            "¡BOOM!",
            [40.0, 40.0, 40.0, 30.0],
            TransferMode::Pixels,
            ConflictChoice::KeepMine,
        );
        held.brush = vec![BrushStroke {
            x: 60.0,
            y: 55.0,
            radius: 12.0,
            erase: true,
        }];
        let patch = extract_patch(&lettered(), &held, &homography, [200.0, 300.0]).unwrap();
        let decoded = image::load_from_memory(&patch.png).unwrap().to_rgba8();
        let centre = decoded
            .get_pixel(decoded.width() / 2, decoded.height() / 2)
            .0;
        assert!(centre[3] < 40, "{centre:?}");
        held.brush.push(BrushStroke {
            x: 60.0,
            y: 55.0,
            radius: 12.0,
            erase: false,
        });
        let patch = extract_patch(&lettered(), &held, &homography, [200.0, 300.0]).unwrap();
        let decoded = image::load_from_memory(&patch.png).unwrap().to_rgba8();
        let centre = decoded
            .get_pixel(decoded.width() / 2, decoded.height() / 2)
            .0;
        assert!(centre[3] > 200, "{centre:?}");
    }

    fn identity_corners() -> [kurbo::Point; 4] {
        [
            kurbo::Point::new(0.0, 0.0),
            kurbo::Point::new(200.0, 0.0),
            kurbo::Point::new(200.0, 300.0),
            kurbo::Point::new(0.0, 300.0),
        ]
    }

    #[test]
    fn a_page_passes_as_one_step_leaving_locked_and_kept_alone() {
        let folder =
            std::env::temp_dir().join(format!("comiceditor-transfer-test-{}", Uuid::now_v7()));
        fs_err::create_dir_all(&folder).unwrap();
        let mut session = Session::create(
            folder.join("work.khr"),
            Meta {
                reference: Some(Reference {
                    source: "/official".to_owned(),
                    fingerprint: "1:1:1".to_owned(),
                    pages: vec!["001".to_owned()],
                    offset: 0,
                    enabled: false,
                    alignments: vec![],
                    transfers: vec![],
                    colors: vec![],

                    embedded: vec![],
                }),
                ..Meta::default()
            },
        )
        .unwrap();
        let block = |x: f64, y: f64, source: &str, translation: Option<&str>, locked: bool| {
            json!({
                "op": "add_layer", "page": "$page", "index": 99,
                "layer": {
                    "kind": "block", "locked": locked, "role": "text",
                    "source": { "content": source, "frame": { "box": { "bounds":
                        { "x": x, "y": y, "width": 40.0, "height": 30.0 } } } },
                    "translation": translation.map(|words| json!({
                        "content": words, "frame": { "box": { "bounds":
                            { "x": x, "y": y, "width": 40.0, "height": 30.0 } } }
                    })),
                }
            })
        };
        // Indexes are fixed up below: layers land in order at the end.
        let mut ops = vec![json!({
            "op": "add_page", "id": "$page", "index": 0,
            "size": { "width": 200, "height": 300 }
        })];
        for (index, held) in [
            block(40.0, 40.0, "Hello", Some("Hola mía"), false),
            block(120.0, 40.0, "Locked", None, true),
            block(40.0, 160.0, "Both", None, false),
        ]
        .into_iter()
        .enumerate()
        {
            let mut held = held;
            held["index"] = json!(index);
            ops.push(held);
        }
        session
            .apply(serde_json::from_value(json!({ "label": "test", "ops": ops })).unwrap())
            .unwrap();
        let project = session.project();
        let page = project.pages().next().unwrap().id;
        let alignment = ReferenceAlignment {
            page,
            reference: "001".to_owned(),
            corners: [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            confidence: 97.0,
        };
        let mut both = choice(
            "Ambos",
            [40.0, 160.0, 40.0, 30.0],
            TransferMode::Both,
            ConflictChoice::KeepMine,
        );
        both.role = Role::Sfx;
        let choices = vec![
            // A different translation already there, kept by default.
            choice(
                "Hola oficial",
                [40.0, 40.0, 40.0, 30.0],
                TransferMode::Editable,
                ConflictChoice::KeepMine,
            ),
            choice(
                "Bloqueado",
                [120.0, 40.0, 40.0, 30.0],
                TransferMode::Editable,
                ConflictChoice::UseReference,
            ),
            both,
            // Nothing on the work page matches: a block is created.
            choice(
                "Nuevo",
                [120.0, 220.0, 40.0, 30.0],
                TransferMode::Editable,
                ConflictChoice::KeepMine,
            ),
            choice(
                "No",
                [120.0, 120.0, 40.0, 30.0],
                TransferMode::Skip,
                ConflictChoice::KeepMine,
            ),
        ];
        let (edit, report) = build_transfer(
            &project,
            page,
            1,
            &alignment,
            "001",
            &choices,
            Some(ColorChoice {
                intensity: 0.8,
                keep_lines: true,
            }),
            &lettered(),
        )
        .unwrap();
        assert_eq!(report.conflicts_kept, 1);
        assert_eq!(report.locked, 1);
        assert_eq!(report.skipped, 1);
        assert_eq!(report.both, 1);
        assert_eq!(report.editable, 1);
        assert_eq!(report.created, 1);
        assert!(report.patch_bytes > 0);
        assert!(report.color && report.color_keep_lines);
        assert_eq!(report.color_intensity, 0.8);
        session.apply(edit.unwrap()).unwrap();
        let project = session.project();
        let texts: Vec<String> = project
            .blocks(page)
            .unwrap()
            .iter()
            .map(|(_, block)| {
                block
                    .translation
                    .as_ref()
                    .map(|text| text.content.text())
                    .unwrap_or_default()
            })
            .collect();
        assert!(texts.contains(&"Hola mía".to_owned()), "{texts:?}");
        assert!(texts.contains(&"Ambos".to_owned()), "{texts:?}");
        assert!(texts.contains(&"Nuevo".to_owned()), "{texts:?}");
        let hidden = project
            .blocks(page)
            .unwrap()
            .iter()
            .any(|(_, block)| block.translation_hidden);
        assert!(hidden);
        let reference = project.meta().reference.clone().unwrap();
        assert!(reference.enabled);
        assert_eq!(reference.transfers.len(), 1);
        assert_eq!(reference.colors.len(), 1);
        assert_eq!(reference.colors[0].intensity, 0.8);
        assert!(reference.colors[0].keep_lines && reference.colors[0].visible);
        // One undo takes the whole page's transfer back.
        session.undo().unwrap();
        let project = session.project();
        assert_eq!(project.blocks(page).unwrap().len(), 3);
        assert!(!project.meta().reference.clone().unwrap().enabled);
        drop(session);
        let _ = fs_err::remove_dir_all(&folder);
    }

    #[test]
    fn a_batch_passes_green_and_included_amber_as_one_step() {
        let folder =
            std::env::temp_dir().join(format!("comiceditor-batch-test-{}", Uuid::now_v7()));
        fs_err::create_dir_all(&folder).unwrap();
        let mut session = Session::create(folder.join("work.khr"), Meta::default()).unwrap();
        // Five work pages against four reference pages: green, amber,
        // red, paired but unaligned, and unpaired.
        let ops: Vec<Value> = (0..5)
            .map(|index| {
                json!({
                    "op": "add_page", "id": format!("$p{index}"), "index": index,
                    "size": { "width": 200, "height": 300 }
                })
            })
            .collect();
        session
            .apply(serde_json::from_value(json!({ "label": "test", "ops": ops })).unwrap())
            .unwrap();
        let pages: Vec<PageId> = session.project().pages().map(|page| page.id).collect();
        let alignment = |page: PageId, name: &str, confidence: f64| ReferenceAlignment {
            page,
            reference: name.to_owned(),
            corners: [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            confidence,
        };
        let reference = Reference {
            source: "/official".to_owned(),
            fingerprint: "1:1:1".to_owned(),
            pages: vec![
                "001".to_owned(),
                "002".to_owned(),
                "003".to_owned(),
                "004".to_owned(),
            ],
            offset: 0,
            enabled: false,
            alignments: vec![
                alignment(pages[0], "001", 97.0),
                alignment(pages[1], "002", 88.0),
                alignment(pages[2], "003", 60.0),
            ],
            transfers: vec![],
            colors: vec![],

            embedded: vec![],
        };
        session
            .apply(Edit {
                label: "test".to_owned(),
                ops: vec![Op::UpdateMeta {
                    patch: json!({ "reference": serde_json::to_value(&reference).unwrap() }),
                }],
            })
            .unwrap();
        let held = |page: PageId, index: usize, text: &str| BatchPageChoice {
            page,
            index,
            choices: vec![choice(
                text,
                [40.0, 40.0, 40.0, 30.0],
                TransferMode::Editable,
                ConflictChoice::KeepMine,
            )],
        };
        let project = session.project();
        // Amber without inclusion, red, unaligned, and unpaired are
        // refused whatever was asked, and nothing is built.
        for (page, index) in [(pages[1], 1), (pages[2], 2), (pages[3], 3), (pages[4], 4)] {
            assert!(
                build_batch(
                    &project,
                    &reference,
                    &[held(page, index, "No")],
                    false,
                    None,
                    |_| { Ok(lettered()) }
                )
                .is_err()
            );
        }
        // Asked out of order, the batch still passes in project order.
        let (edit, report) = build_batch(
            &project,
            &reference,
            &[held(pages[1], 1, "Ámbar"), held(pages[0], 0, "Verde")],
            true,
            Some(ColorChoice {
                intensity: 1.0,
                keep_lines: true,
            }),
            |_| Ok(lettered()),
        )
        .unwrap();
        assert_eq!(
            (
                report.green,
                report.amber,
                report.red,
                report.unaligned,
                report.unpaired
            ),
            (1, 1, 1, 1, 1)
        );
        assert_eq!(report.passed_pages, 2);
        assert_eq!(report.editable, 2);
        assert_eq!(report.color_pages, 2);
        assert_eq!(
            report
                .pages
                .iter()
                .map(|page| page.page_number)
                .collect::<Vec<_>>(),
            vec![1, 2]
        );
        session.apply(edit.unwrap()).unwrap();
        let project = session.project();
        let reference = project.meta().reference.clone().unwrap();
        assert!(reference.enabled);
        assert_eq!(reference.transfers.len(), 2);
        assert_eq!(reference.colors.len(), 2);
        // A page that already passed is refused by a later batch, so
        // its review state is never reset by running the batch again.
        assert!(
            build_batch(
                &project,
                &reference,
                &[held(pages[0], 0, "Otra")],
                true,
                None,
                |_| { Ok(lettered()) }
            )
            .is_err()
        );
        // Colour alone on a page whose texts and colour already
        // passed is refused too.
        assert!(
            build_batch(
                &project,
                &reference,
                &[BatchPageChoice {
                    page: pages[0],
                    index: 0,
                    choices: vec![],
                }],
                true,
                Some(ColorChoice {
                    intensity: 0.5,
                    keep_lines: false,
                }),
                |_| { Ok(lettered()) }
            )
            .is_err()
        );
        // One undo takes the whole batch back, colour included.
        session.undo().unwrap();
        let project = session.project();
        assert_eq!(project.blocks(pages[0]).unwrap().len(), 0);
        assert_eq!(project.blocks(pages[1]).unwrap().len(), 0);
        assert!(
            project
                .meta()
                .reference
                .clone()
                .unwrap()
                .transfers
                .is_empty()
        );
        assert!(project.meta().reference.clone().unwrap().colors.is_empty());
        drop(session);
        let _ = fs_err::remove_dir_all(&folder);
    }

    #[test]
    fn color_alone_passes_without_marking_texts_passed() {
        let folder =
            std::env::temp_dir().join(format!("comiceditor-color-test-{}", Uuid::now_v7()));
        fs_err::create_dir_all(&folder).unwrap();
        let mut session = Session::create(
            folder.join("work.khr"),
            Meta {
                reference: Some(Reference {
                    source: "/official".to_owned(),
                    fingerprint: "1:1:1".to_owned(),
                    pages: vec!["001".to_owned()],
                    offset: 0,
                    enabled: false,
                    alignments: vec![],
                    transfers: vec![],
                    colors: vec![],

                    embedded: vec![],
                }),
                ..Meta::default()
            },
        )
        .unwrap();
        session
            .apply(
                serde_json::from_value(json!({
                    "label": "test",
                    "ops": [{ "op": "add_page", "id": "$page", "index": 0,
                              "size": { "width": 200, "height": 300 } }]
                }))
                .unwrap(),
            )
            .unwrap();
        let project = session.project();
        let page = project.pages().next().unwrap().id;
        let alignment = ReferenceAlignment {
            page,
            reference: "001".to_owned(),
            corners: [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            confidence: 97.0,
        };
        let (edit, report) = build_transfer(
            &project,
            page,
            1,
            &alignment,
            "001",
            &[],
            Some(ColorChoice {
                intensity: 0.6,
                keep_lines: false,
            }),
            &lettered(),
        )
        .unwrap();
        assert!(report.color && !report.color_keep_lines);
        session.apply(edit.unwrap()).unwrap();
        let reference = session.project().meta().reference.clone().unwrap();
        assert_eq!(reference.colors.len(), 1);
        assert!(reference.transfers.is_empty());
        assert!(reference.enabled);
        session.undo().unwrap();
        assert!(
            session
                .project()
                .meta()
                .reference
                .clone()
                .unwrap()
                .colors
                .is_empty()
        );
        drop(session);
        let _ = fs_err::remove_dir_all(&folder);
    }
}
