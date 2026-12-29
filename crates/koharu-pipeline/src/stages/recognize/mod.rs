//! Recognition: each block's source wording, read from the scan inside its
//! source's frame, with the glyphs of the page's other blocks there blanked
//! in the crop's median colour: a frame can reach over a neighbour's
//! lettering, which would be read as this block's. One call reads every page
//! the task holds.

mod clean;
mod model;

use std::sync::{Arc, Mutex};

use image::{DynamicImage, GrayImage, Luma, Rgb, RgbImage};
use koharu_scene::{CorrectionField, LayerId, Rect, TextCase, apply_corrections, recase};
use serde::{Deserialize, Serialize};
use serde_json::json;

pub use self::model::Recognizer;
use anyhow::Context as _;

use super::{Member, Task, action, key, writable};
use crate::{PipelineConfig, Stage};

/// A mean OCR confidence under this marks the block doubtful.
const DOUBTFUL_BELOW: f32 = 0.8;

/// A block, the source text it held when its crop was cut (so an edit made
/// while the model works isn't overwritten), and the crop itself.
type Crop = (LayerId, String, DynamicImage);

/// One page's readings paired with their blocks; `None` when that page
/// could not be read and the rest went on without it.
type PageReadings = Option<Vec<((LayerId, String), model::Reading)>>;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct RecognizerConfig {
    pub model: Recognizer,
    /// The recognizer Contrastar reads one block with, chosen in
    /// settings; the main one when unset. Its reading is only shown:
    /// nothing is written until the reviewer uses it.
    pub contrast: Option<Recognizer>,
    /// The case every reading is settled in as it lands, chosen in
    /// settings; as read when unset. The glossary's own writing is
    /// restored either way.
    pub case: Option<TextCase>,
}

pub(crate) async fn recognize(task: &Task, config: &PipelineConfig) -> anyhow::Result<()> {
    let members = task.members.clone();
    let read = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut read = Vec::new();
        let mut failed = None;
        for member in members {
            let _span =
                tracing::info_span!("read", stage = %Stage::Recognize, page = member.index + 1)
                    .entered();
            // One page that cannot be cropped does not stop the rest.
            match crops(&member) {
                Ok(Some(crops)) => read.push((member, crops)),
                Ok(None) => {
                    tracing::info!(
                        run = member.run.0,
                        page = member.page_number(),
                        run_page = member.index + 1,
                        blocks = member.block_count(),
                        crops = 0,
                        "ocr: página sin recortes para leer"
                    );
                }
                Err(error) => {
                    tracing::warn!(%error, "no se pudo preparar una página para el OCR; se sigue con las demás");
                    failed.get_or_insert(error);
                }
            }
        }
        if read.is_empty()
            && let Some(error) = failed
        {
            return Err(error);
        }
        Ok(read)
    })
    .await??;
    if read.is_empty() {
        return Ok(());
    }
    let (members, crops): (Vec<Member>, Vec<Vec<Crop>>) = read.into_iter().unzip();
    let key = key(Stage::Recognize, config).expect("a recognizer is Koharu's");
    let model = config.recognizer.model;
    let (texts, language) = task
        .inference(&members.iter().collect::<Vec<_>>(), move |models| {
            let recognizer = models.get(&key, |device| model::load(model, device))?;
            let counts: Vec<usize> = crops.iter().map(Vec::len).collect();
            let (mut blocks, mut before, mut images) = (Vec::new(), Vec::new(), Vec::new());
            for (block, held, image) in crops.into_iter().flatten() {
                blocks.push(block);
                before.push(held);
                images.push(image);
            }
            let _span = tracing::info_span!("ocr", crops = images.len()).entered();
            let clean = |readings: Vec<model::Reading>| {
                readings
                    .into_iter()
                    .map(|reading| model::Reading {
                        text: clean::clean(&reading.text),
                        ..reading
                    })
                    .collect::<Vec<_>>()
            };
            // Every page in one batch, as before; if that fails, page by
            // page, so one page the recognizer chokes on does not lose
            // the readings of the rest.
            let texts: Vec<Option<Vec<model::Reading>>> = match recognizer.inference(&images) {
                Ok(readings) if readings.len() == images.len() => {
                    let mut readings = clean(readings).into_iter();
                    counts
                        .iter()
                        .map(|count| Some(readings.by_ref().take(*count).collect()))
                        .collect()
                }
                batch => {
                    let mut texts = Vec::new();
                    let mut at = 0;
                    for count in &counts {
                        match recognizer.inference(&images[at..at + count]) {
                            Ok(readings) if readings.len() == *count => {
                                texts.push(Some(clean(readings)));
                            }
                            Ok(readings) => {
                                tracing::warn!(
                                    "{} texts for {} blocks; se salta esa página",
                                    readings.len(),
                                    count
                                );
                                texts.push(None);
                            }
                            Err(error) => {
                                tracing::warn!(%error, "el OCR falló en una página; se sigue con las demás");
                                texts.push(None);
                            }
                        }
                        at += count;
                    }
                    if texts.iter().all(Option::is_none) {
                        let readings = batch?;
                        anyhow::bail!(
                            "{} texts for {} blocks",
                            readings.len(),
                            images.len()
                        );
                    }
                    texts
                }
            };
            let mut read = blocks.into_iter().zip(before);
            let texts: Vec<PageReadings> = counts
                .into_iter()
                .zip(texts)
                .map(|(count, texts)| {
                    let page: Vec<_> = read.by_ref().take(count).collect();
                    texts.map(|texts| page.into_iter().zip(texts).collect())
                })
                .collect();
            Ok((texts, recognizer.language()))
        })
        .await?;
    let name = model.to_string();
    let case = config.recognizer.case;
    let mut failed = None;
    let mut applied_any = false;
    for (member, texts) in members.iter().zip(texts) {
        let Some(texts) = texts else {
            tracing::info!(
                run = member.run.0,
                page = member.page_number(),
                run_page = member.index + 1,
                blocks = member.block_count(),
                readings = 0,
                written = 0,
                empty = 0,
                "ocr: página saltada sin lecturas"
            );
            continue;
        };
        let readings = texts.len();
        // Counts only, filled by the write below and logged once it
        // lands: readings written, of those empty, and readings left
        // unwritten because the block went or was edited meanwhile.
        let counts = Arc::new(Mutex::new((0_usize, 0_usize, 0_usize, 0_usize)));
        let written_counts = Arc::clone(&counts);
        let name = name.clone();
        let applied = member
            .apply(Stage::Recognize, move |session| {
                let project = session.project();
                let mut ops = Vec::new();
                for ((block, before), reading) in texts {
                    let Some(found) = writable(&project, block) else {
                        written_counts.lock().unwrap().2 += 1;
                        continue;
                    };
                    // An edit made while the model worked wins over the
                    // reading, as in translation.
                    if found.source.content.text() != before {
                        written_counts.lock().unwrap().3 += 1;
                        tracing::warn!(
                            "un bloque se editó mientras se reconocía el texto; se conserva tu edición y no se aplica el OCR de ese bloque"
                        );
                        continue;
                    }
                    // The project's persistent corrections settle the OCR
                    // as it's written, as they settle a translation.
                    let text = apply_corrections(
                        &reading.text,
                        &project.meta().corrections,
                        CorrectionField::Source,
                    );
                    // And the case settings name, if any, with the
                    // glossary's own writing restored.
                    let text = match case {
                        Some(case) => recase(
                            &text,
                            case,
                            &project.meta().glossary,
                            CorrectionField::Source,
                        ),
                        None => text,
                    };
                    // A reading the recognizer itself doubts is marked
                    // doubtful for review; a sure one clears a mark an
                    // earlier doubtful reading left. A recognizer with
                    // no confidence leaves the mark as it stands.
                    {
                        let mut counts = written_counts.lock().unwrap();
                        counts.0 += 1;
                        if text.trim().is_empty() {
                            counts.1 += 1;
                        }
                    }
                    let mut patch = json!({"source": {"content": text, "language": language}});
                    if let Some(confidence) = reading.confidence {
                        patch["doubtful"] = json!(confidence < DOUBTFUL_BELOW);
                    }
                    ops.push(koharu_scene::Op::UpdateLayer {
                        layer: block.into(),
                        patch,
                    });
                    // The confidence itself, for the Guion's warning; a
                    // reading without one clears any an earlier reading
                    // left, so it never describes another recognizer's
                    // text.
                    ops.push(koharu_scene::Op::SetAttribute {
                        layer: block.into(),
                        namespace: "ocr".to_owned(),
                        key: "confidence".to_owned(),
                        value: reading.confidence.map(|confidence| {
                            json!({
                                "mean": confidence,
                                "lowWords": reading
                                    .low_words
                                    .iter()
                                    .map(|(word, sure)| json!({"word": word, "confidence": sure}))
                                    .collect::<Vec<_>>(),
                            })
                        }),
                    });
                    ops.push(koharu_scene::Op::SetAttribute {
                        layer: block.into(),
                        namespace: "c2pa".to_owned(),
                        key: "ocr".to_owned(),
                        value: Some(action("c2pa.created", &name, None)),
                    });
                }
                Ok(ops)
            })
            .await;
        // A page that cannot take its readings does not stop the rest.
        match applied {
            Ok(()) => {
                applied_any = true;
                let (written, empty, skipped, edited) = *counts.lock().unwrap();
                tracing::info!(
                    run = member.run.0,
                    page = member.page_number(),
                    run_page = member.index + 1,
                    blocks = member.block_count(),
                    readings,
                    written,
                    empty,
                    skipped,
                    edited,
                    "ocr: lecturas escritas en página"
                );
            }
            Err(error) => {
                tracing::warn!(%error, "no se pudo aplicar el OCR de una página; se sigue con las demás");
                failed.get_or_insert(error);
            }
        }
    }
    if !applied_any && let Some(error) = failed {
        return Err(error);
    }
    Ok(())
}

/// One block read with the contrast recognizer, returned and never
/// written: the reviewer compares it with the source as it stands and
/// uses it only by their own click.
pub(crate) async fn contrast(task: &Task, config: &PipelineConfig) -> anyhow::Result<String> {
    let member = task.members[0].clone();
    let read = member.clone();
    let crops = tokio::task::spawn_blocking(move || crops(&read)).await??;
    let Some(crops) = crops else {
        anyhow::bail!("the block has no crop to read");
    };
    let model = config
        .recognizer
        .contrast
        .unwrap_or(config.recognizer.model);
    let mut contrast_config = config.clone();
    contrast_config.recognizer.model = model;
    let key = key(Stage::Recognize, &contrast_config).expect("a recognizer is Koharu's");
    let images: Vec<DynamicImage> = crops.into_iter().map(|(_, _, image)| image).collect();
    let texts = task
        .inference(&[&member], move |models| {
            let recognizer = models.get(&key, |device| model::load(model, device))?;
            recognizer.inference(&images)
        })
        .await?;
    let reading = texts.into_iter().next().context("no reading")?;
    let text = clean::clean(&reading.text);
    // Settled in the case a run would write it in, so the comparison
    // is with the reading as it would land.
    Ok(match config.recognizer.case {
        Some(case) => recase(
            &text,
            case,
            &member.session.lock().project().meta().glossary,
            CorrectionField::Source,
        ),
        None => text,
    })
}

/// Each of the page's blocks the task works on, and the scan inside its
/// source's frame; `None` when there's none.
fn crops(member: &Member) -> anyhow::Result<Option<Vec<Crop>>> {
    let Some((project, scan)) = member.scan()? else {
        tracing::info!(
            run = member.run.0,
            page = member.page_number(),
            run_page = member.index + 1,
            blocks = member.block_count(),
            eligible = 0,
            crops = 0,
            scan = false,
            "ocr: recortes preparados"
        );
        return Ok(None);
    };
    let (width, height) = (scan.width(), scan.height());
    let masks: Vec<(LayerId, Rect, GrayImage)> = {
        let session = member.session.lock();
        project
            .blocks(member.page)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(id, block)| {
                let tiles = session.tiles(block.mask.id, None).ok()?;
                let (rect, mask) = tiles.coverage(width, height)?;
                Some((id, rect, mask))
            })
            .collect()
    };
    let eligible = member.blocks(&project);
    let eligible_count = eligible.len();
    let crops: Vec<Crop> = eligible
        .into_iter()
        .filter_map(|(id, block)| {
            let rect = Rect::covering(block.source.bounds()?, width, height)?;
            let mut crop = scan
                .crop_imm(rect.x as u32, rect.y as u32, rect.width, rect.height)
                .to_rgb8();
            blank(&mut crop, rect, id, &masks);
            Some((
                id,
                block.source.content.text(),
                DynamicImage::ImageRgb8(crop),
            ))
        })
        .collect();
    tracing::info!(
        run = member.run.0,
        page = member.page_number(),
        run_page = member.index + 1,
        blocks = member.block_count(),
        eligible = eligible_count,
        crops = crops.len(),
        scan = true,
        "ocr: recortes preparados"
    );
    Ok((!crops.is_empty()).then_some(crops))
}

/// Blanks in `crop`, the scan over `rect`, the pixels of the other blocks'
/// `masks` that block `own`'s mask doesn't hold, in the crop's median colour.
fn blank(crop: &mut RgbImage, rect: Rect, own: LayerId, masks: &[(LayerId, Rect, GrayImage)]) {
    // A mask that does not reach the crop cannot blank anything in it:
    // discard those first, so a page of many blocks does not pay the
    // median and the two full-crop maps for every neighbour elsewhere.
    // The pixels are the same either way.
    let reaches = |at: &Rect| {
        at.x < rect.x + rect.width as i32
            && rect.x < at.x + at.width as i32
            && at.y < rect.y + rect.height as i32
            && rect.y < at.y + at.height as i32
    };
    if !masks.iter().any(|(id, at, _)| *id != own && reaches(at)) {
        return;
    }
    // Each channel's middle value, the one a sort would put at `len / 2`:
    // count the pixels of each value, then add the counts up from 0 until they
    // pass the middle. An empty crop has none, and gets white.
    let middle = crop.pixels().len() / 2;
    let median: [u8; 3] = std::array::from_fn(|channel| {
        let mut counts = [0; 256];
        for pixel in crop.pixels() {
            counts[usize::from(pixel[channel])] += 1;
        }
        let mut seen = 0;
        for (value, count) in counts.into_iter().enumerate() {
            seen += count;
            if seen > middle {
                return value as u8;
            }
        }
        u8::MAX
    });
    // The crop's pixels the other blocks' masks hold, and those `own`'s do.
    // Each mask is read only where it lies over the crop.
    let (width, height) = crop.dimensions();
    let mut others = GrayImage::new(width, height);
    let mut mine = GrayImage::new(width, height);
    for (id, at, mask) in masks.iter().filter(|(_, at, _)| reaches(at)) {
        let held = if *id == own { &mut mine } else { &mut others };
        let (left, top) = (at.x - rect.x, at.y - rect.y);
        let columns = left.max(0)..(left + mask.width() as i32).min(width as i32);
        let rows = top.max(0)..(top + mask.height() as i32).min(height as i32);
        for y in rows {
            for x in columns.clone() {
                if mask.get_pixel((x - left) as u32, (y - top) as u32)[0] != 0 {
                    held.put_pixel(x as u32, y as u32, Luma([u8::MAX]));
                }
            }
        }
    }
    for (x, y, pixel) in crop.enumerate_pixels_mut() {
        if others.get_pixel(x, y)[0] != 0 && mine.get_pixel(x, y)[0] == 0 {
            *pixel = Rgb(median);
        }
    }
}

#[cfg(test)]
mod tests {
    use koharu_scene::Uuid;

    use super::*;

    fn id(n: u128) -> LayerId {
        LayerId(Uuid::from_u128(n))
    }

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn blank_discards_masks_that_do_not_reach_the_crop() {
        // A foreign mask elsewhere on the page leaves every pixel alone,
        // however full it is.
        let mut crop = RgbImage::from_pixel(2, 2, Rgb([10, 20, 30]));
        crop.put_pixel(0, 0, Rgb([200, 0, 0]));
        let before = crop.clone();
        let far = GrayImage::from_pixel(4, 4, Luma([u8::MAX]));
        blank(
            &mut crop,
            rect(0, 0, 2, 2),
            id(1),
            &[(id(2), rect(10, 10, 4, 4), far)],
        );
        assert_eq!(crop, before);
    }

    #[test]
    fn blank_still_blanks_a_reaching_neighbour_and_spares_own() {
        // The neighbour reaches the left column; own mask holds its top
        // pixel, so only the bottom-left one takes the median colour.
        let mut crop = RgbImage::from_pixel(2, 2, Rgb([10, 20, 30]));
        crop.put_pixel(0, 0, Rgb([200, 0, 0]));
        crop.put_pixel(0, 1, Rgb([0, 200, 0]));
        let neighbour = GrayImage::from_pixel(1, 2, Luma([u8::MAX]));
        let mut own = GrayImage::new(1, 2);
        own.put_pixel(0, 0, Luma([u8::MAX]));
        blank(
            &mut crop,
            rect(0, 0, 2, 2),
            id(1),
            &[
                (id(2), rect(0, 0, 1, 2), neighbour),
                (id(1), rect(0, 0, 1, 2), own),
            ],
        );
        assert_eq!(*crop.get_pixel(0, 0), Rgb([200, 0, 0]));
        // Median of the four pixels, channel by channel.
        assert_eq!(*crop.get_pixel(0, 1), Rgb([10, 20, 30]));
        assert_eq!(*crop.get_pixel(1, 0), Rgb([10, 20, 30]));
        assert_eq!(*crop.get_pixel(1, 1), Rgb([10, 20, 30]));
    }
}
