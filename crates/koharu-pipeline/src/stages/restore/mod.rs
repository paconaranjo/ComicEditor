//! Restoration: the page's picture cleaned and upscaled by a chain of
//! local ONNX models, before detection reads it. The result lands as the
//! page's bottom layer, the page resized to it with every layer's
//! coordinates scaled along, as one undo step. No Original layer is left
//! behind: the restored layer records the untouched picture's file (and
//! region) in its attributes, so running restoration again starts from
//! the original, never from its own output. Later stages read the
//! restored layer while it shows (see `Member::scan`).

use std::{collections::BTreeMap, io::Cursor, sync::Arc};

use image::{DynamicImage, ImageFormat, RgbaImage, imageops::FilterType};
use koharu_ml::restore::{CustomRestoreModel, Restore, RestoreModel, RestoreStep};

pub use koharu_ml::restore::CustomRestoreModel as CustomModel;
pub use koharu_ml::restore::scale_from_name;
use koharu_scene::{Content, Hash, Image, NewLayer, Op, Size};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{Member, Task, action, key};
use crate::Event;
use crate::{PipelineConfig, Stage};

/// A named chain, as the Run menu offers them. Editing the chain by hand
/// makes it `Custom`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[derive(specta::Type)]
pub enum RestorePreset {
    /// 1xDeJPG only: clean, same size.
    Clean,
    /// 1xDeJPG then 2x AnimeSharp: clean and upscale line art.
    #[default]
    CleanScaleComic,
    /// 4x UltraSharp: upscale a photograph.
    ScalePhoto,
    /// The chain as the user built it.
    Custom,
}

impl RestorePreset {
    fn chain(self) -> Option<Vec<&'static str>> {
        match self {
            Self::Clean => Some(vec!["1x-dejpg"]),
            Self::CleanScaleComic => Some(vec!["1x-dejpg", "2x-animesharp"]),
            Self::ScalePhoto => Some(vec!["4x-ultrasharp"]),
            Self::Custom => None,
        }
    }
}

/// `[pipeline.restorer]`: the preset or hand-built chain, the editorial
/// size cap, and whether the interface previews before applying.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct RestorerConfig {
    pub preset: RestorePreset,
    /// The custom chain of model ids, in order; a preset ignores it
    /// until edited.
    pub models: Vec<String>,
    /// The user's own ONNX models, by the ids the chain names.
    pub custom_models: Vec<CustomRestoreModel>,
    /// Widest the restored page may be, in pixels; `None` for no cap.
    pub max_width: Option<u32>,
    /// Densest the restored page may be, for a 170 mm editorial page
    /// width; `None` for no cap. The tighter of the two caps wins.
    pub max_ppi: Option<u32>,
    /// Preview the result with a before/after slider and apply or
    /// discard it before the next stage (one page at a time).
    pub preview: bool,
}

impl Default for RestorerConfig {
    fn default() -> Self {
        Self {
            preset: RestorePreset::default(),
            models: vec!["1x-dejpg".to_owned(), "2x-animesharp".to_owned()],
            custom_models: Vec::new(),
            max_width: Some(2400),
            max_ppi: Some(300),
            preview: true,
        }
    }
}

impl RestorerConfig {
    /// The chain that runs, in order.
    #[must_use]
    pub fn chain(&self) -> Vec<RestoreStep> {
        let ids: Vec<String> = match self.preset.chain() {
            Some(preset) => preset.into_iter().map(str::to_owned).collect(),
            None => self.models.clone(),
        };
        ids.iter()
            .filter_map(|id| {
                RestoreModel::from_id(id)
                    .map(RestoreStep::Builtin)
                    .or_else(|| {
                        self.custom_models
                            .iter()
                            .find(|model| model.id == *id)
                            .cloned()
                            .map(RestoreStep::Custom)
                    })
            })
            .collect()
    }

    /// The size a `width`x`height` original restores to: the chain's
    /// native scale, brought down with Lanczos to the editorial cap when
    /// it passes it, proportion kept and nothing cropped. A chain that
    /// falls short of the cap stays at its native size; no plain resize
    /// invents the rest.
    #[must_use]
    pub fn target_size(&self, width: u32, height: u32) -> Size {
        let scale: u32 = self.chain().iter().map(|model| model.scale()).product();
        let native = Size {
            width: width.saturating_mul(scale.max(1)),
            height: height.saturating_mul(scale.max(1)),
        };
        let ppi_cap = self
            .max_ppi
            .map(|ppi| (f64::from(ppi) * 170.0 / 25.4).round() as u32);
        let cap = [self.max_width, ppi_cap]
            .into_iter()
            .flatten()
            .filter(|cap| *cap > 0)
            .min();
        match cap {
            Some(cap) if native.width > cap => Size {
                width: cap,
                height: ((f64::from(native.height) * f64::from(cap) / f64::from(native.width))
                    .round() as u32)
                    .max(1),
            },
            _ => native,
        }
    }
}

pub(crate) async fn restore(task: &Task, config: &PipelineConfig) -> anyhow::Result<()> {
    let restorer = config.restorer.clone();
    let chain = restorer.chain();
    anyhow::ensure!(!chain.is_empty(), "the restore chain is empty; add a model");
    let members = task.members.clone();
    let read = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut read = Vec::new();
        for member in members {
            if let Some((_, original)) = member.original()? {
                read.push((member, original));
            }
        }
        Ok(read)
    })
    .await??;
    if read.is_empty() {
        return Ok(());
    }
    let (members, originals): (Vec<Member>, Vec<Arc<DynamicImage>>) = read.into_iter().unzip();
    let key = key(Stage::Restore, config).expect("a restorer is Koharu's");
    let events = task.events.clone();
    let places: Vec<_> = members
        .iter()
        .map(|member| (member.run, member.page))
        .collect();
    let restored = task
        .inference(&members.iter().collect::<Vec<_>>(), move |models| {
            // Say so while the chain downloads or loads: that can take as
            // long as the tiles, and silence reads as a hang.
            for (run, page) in &places {
                events.send(Event::Progress {
                    run: *run,
                    page: *page,
                    stage: Stage::Restore,
                    completed: 0,
                    total: 0,
                    detail: "loading".to_owned(),
                });
            }
            // The automatic MangaJaNai entry loads a different model per
            // page height class, so pages group by the classes their
            // chain resolves to; every other chain is one group.
            let mut restored = Vec::with_capacity(originals.len());
            for (original, (run, page)) in originals.iter().zip(&places) {
                let mut page_key = key.clone();
                let mut height = original.height();
                let mut used = Vec::with_capacity(chain.len());
                for model in &chain {
                    if let Some(class) = model.manga_height(height) {
                        page_key.name.push('-');
                        page_key.name.push_str(class);
                    }
                    used.push((model.resolved_id(height), model.license()));
                    height = height.saturating_mul(model.scale());
                }
                let page_height = original.height();
                let restore =
                    models.get(&page_key, |_device| Restore::load(&chain, page_height))?;
                let provider = restore.provider();
                let ran = restore.inference_reporting(original, &mut |model, done, total| {
                    events.send(Event::Progress {
                        run: *run,
                        page: *page,
                        stage: Stage::Restore,
                        completed: done,
                        total,
                        detail: format!("{} \u{b7} {provider}", model.id()),
                    });
                })?;
                restored.push((
                    fit(
                        &ran,
                        restorer.target_size(original.width(), original.height()),
                    ),
                    used,
                ));
            }
            Ok(restored)
        })
        .await?;
    for (member, (image, used)) in members.iter().zip(restored) {
        let page = member.page;
        member
            .apply(Stage::Restore, move |session| {
                write(&session.project(), page, &image, &used)
            })
            .await?;
    }
    Ok(())
}

/// `image` at exactly `size`, Lanczos down (or up, when the cap asked for
/// a size between chain steps); itself when it already is.
fn fit(image: &RgbaImage, size: Size) -> RgbaImage {
    match image.dimensions() == (size.width, size.height) {
        true => image.clone(),
        false => image::imageops::resize(image, size.width, size.height, FilterType::Lanczos3),
    }
}

/// The ops that put `image` on `page` as its restored base: the file, the
/// page resized to it, any earlier restored base and any Original layer
/// an earlier version left removed, and the new layer at the bottom,
/// marked so later stages read it and recording the untouched picture's
/// file and region, so a later run starts from it again. A resize would
/// turn the background into an Original layer, so the background is
/// cleared first; its file stays in the project, named by the attribute.
fn write(
    project: &koharu_scene::Project,
    page: koharu_scene::PageId,
    image: &RgbaImage,
    chain: &[(String, &'static str)],
) -> anyhow::Result<Vec<Op>> {
    let Some(page_view) = project.page(page).ok() else {
        return Ok(Vec::new());
    };
    let size = Size {
        width: image.width(),
        height: image.height(),
    };
    let mut bytes = Vec::new();
    DynamicImage::ImageRgba8(image.clone())
        .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)?;
    let file = Hash::of(&bytes);
    let mut ops = vec![Op::AddFile { bytes }];
    let marked = |layer: &koharu_scene::Layer, mark: &str| {
        layer
            .attributes
            .get("restore")
            .and_then(|restore| restore.get(mark))
            .and_then(serde_json::Value::as_bool)
            == Some(true)
    };
    // The untouched picture, wherever an earlier run left it: the
    // background, an Original layer, or the earlier base's record.
    let original = page_view
        .background
        .map(|background| (background.file, background.region))
        .or_else(|| {
            page_view
                .layers
                .iter()
                .find(|layer| marked(layer, "original"))
                .and_then(|layer| match &layer.content {
                    Content::Image(image) => Some((
                        image.file,
                        layer
                            .attributes
                            .get("restore")
                            .and_then(|restore| restore.get("region"))
                            .and_then(|region| {
                                serde_json::from_value::<koharu_scene::Rect>(region.clone()).ok()
                            }),
                    )),
                    _ => None,
                })
        })
        .or_else(|| {
            page_view
                .layers
                .iter()
                .find(|layer| marked(layer, "base"))
                .and_then(|layer| {
                    let record = layer.attributes.get("restore")?.get("original")?;
                    let file = record.get("file")?.as_str()?.parse().ok()?;
                    let region = record.get("region").and_then(|region| {
                        serde_json::from_value::<koharu_scene::Rect>(region.clone()).ok()
                    });
                    Some((file, region))
                })
        });
    // An earlier restored base and any Original layer go; the new base
    // takes the bottom.
    for layer in &page_view.layers {
        if marked(layer, "base") || marked(layer, "original") {
            ops.push(Op::RemoveLayer {
                layer: layer.id.into(),
            });
        }
    }
    if page_view.size != size {
        if page_view.background.is_some() {
            ops.push(Op::SetBackground {
                page: page.into(),
                background: None,
            });
        }
        ops.push(Op::ResizePage {
            page: page.into(),
            size,
        });
    }
    let mut restore = BTreeMap::from([
        ("base".to_owned(), json!(true)),
        (
            "models".to_owned(),
            json!(chain.iter().map(|(id, _)| id).collect::<Vec<_>>()),
        ),
        (
            "licenses".to_owned(),
            json!(chain.iter().map(|(_, license)| license).collect::<Vec<_>>()),
        ),
    ]);
    if let Some((file, region)) = original {
        restore.insert(
            "original".to_owned(),
            json!({ "file": file.to_string(), "region": region }),
        );
    }
    let mut attributes = BTreeMap::new();
    attributes.insert("restore".to_owned(), restore);
    attributes.insert(
        "c2pa".to_owned(),
        BTreeMap::from([(
            "restore".to_owned(),
            action(
                "c2pa.edited",
                &chain
                    .iter()
                    .map(|(id, _)| id.as_str())
                    .collect::<Vec<_>>()
                    .join("+"),
                None,
            ),
        )]),
    );
    ops.push(Op::AddLayer {
        id: None,
        page: page.into(),
        parent: None,
        index: 0,
        layer: Box::new(NewLayer {
            name: "Restored".to_owned(),
            visible: true,
            locked: false,
            opacity: Default::default(),
            blend: None,
            attributes,
            content: Content::Image(Image {
                file,
                transform: Default::default(),
            }),
        }),
    });
    Ok(ops)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_name_their_chains() {
        let config = RestorerConfig::default();
        assert_eq!(
            config.chain(),
            vec![
                RestoreStep::Builtin(RestoreModel::Dejpg),
                RestoreStep::Builtin(RestoreModel::AnimeSharp)
            ]
        );
        let clean = RestorerConfig {
            preset: RestorePreset::Clean,
            ..config.clone()
        };
        assert_eq!(
            clean.chain(),
            vec![RestoreStep::Builtin(RestoreModel::Dejpg)]
        );
        let custom = RestorerConfig {
            preset: RestorePreset::Custom,
            models: vec!["1x-dehalftone".to_owned(), "4x-ultrasharp".to_owned()],
            ..config
        };
        assert_eq!(
            custom.chain(),
            vec![
                RestoreStep::Builtin(RestoreModel::Dehalftone),
                RestoreStep::Builtin(RestoreModel::UltraSharp)
            ]
        );
    }

    #[test]
    fn the_cap_brings_a_page_down_in_proportion() {
        // 1600x2400 through 2x is 3200x4800; the 300 ppi cap for 170 mm
        // is 2008 wide, tighter than the 2400 width cap.
        let config = RestorerConfig::default();
        assert_eq!(
            config.target_size(1600, 2400),
            Size {
                width: 2008,
                height: 3012
            }
        );
        // Under the cap, the chain's native size stands.
        assert_eq!(
            config.target_size(800, 1200),
            Size {
                width: 1600,
                height: 2400
            }
        );
        // No caps: native size, however large.
        let uncapped = RestorerConfig {
            max_width: None,
            max_ppi: None,
            ..config
        };
        assert_eq!(
            uncapped.target_size(1600, 2400),
            Size {
                width: 3200,
                height: 4800
            }
        );
    }
}
