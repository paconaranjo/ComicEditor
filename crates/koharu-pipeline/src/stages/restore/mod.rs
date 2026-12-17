//! Restoration: the page's picture cleaned and upscaled by a chain of
//! local ONNX models, before detection reads it. The result lands as the
//! bottom layer over the untouched original, the page resized to it with
//! every layer's coordinates scaled along, as one undo step. Later stages
//! read the restored layer while it shows (see `Member::scan`); running
//! restoration again starts from the original, never from its own output.

use std::{collections::BTreeMap, io::Cursor, sync::Arc};

use image::{DynamicImage, ImageFormat, RgbaImage, imageops::FilterType};
use koharu_ml::restore::{Restore, RestoreModel};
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
    fn chain(self) -> Option<Vec<RestoreModel>> {
        match self {
            Self::Clean => Some(vec![RestoreModel::Dejpg]),
            Self::CleanScaleComic => {
                Some(vec![RestoreModel::Dejpg, RestoreModel::AnimeSharp])
            }
            Self::ScalePhoto => Some(vec![RestoreModel::UltraSharp]),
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
    /// The custom chain, in order; a preset ignores it until edited.
    pub models: Vec<RestoreModel>,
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
            models: vec![RestoreModel::Dejpg, RestoreModel::AnimeSharp],
            max_width: Some(2400),
            max_ppi: Some(300),
            preview: true,
        }
    }
}

impl RestorerConfig {
    /// The chain that runs, in order.
    #[must_use]
    pub fn chain(&self) -> Vec<RestoreModel> {
        self.preset.chain().unwrap_or_else(|| self.models.clone())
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
                height: ((f64::from(native.height) * f64::from(cap)
                    / f64::from(native.width))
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
    anyhow::ensure!(
        !chain.is_empty(),
        "the restore chain is empty; add a model"
    );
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
    let places: Vec<_> = members.iter().map(|member| (member.run, member.page)).collect();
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
            let restore = models.get(&key, |_device| Restore::load(&chain))?;
            originals
                .iter()
                .zip(&places)
                .map(|(original, (run, page))| {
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
                    Ok(fit(&ran, restorer.target_size(original.width(), original.height())))
                })
                .collect::<anyhow::Result<Vec<RgbaImage>>>()
        })
        .await?;
    let chain = config.restorer.chain();
    for (member, image) in members.iter().zip(restored) {
        let chain = chain.clone();
        let page = member.page;
        member
            .apply(Stage::Restore, move |session| {
                write(&session.project(), page, &image, &chain)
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
/// page resized to it (the original background becoming the Original
/// layer under it), any earlier restored base removed, and the new layer
/// just above the original, marked so later stages read it.
fn write(
    project: &koharu_scene::Project,
    page: koharu_scene::PageId,
    image: &RgbaImage,
    chain: &[RestoreModel],
) -> anyhow::Result<Vec<Op>> {
    let Some(page_view) = project.page(page).ok() else {
        return Ok(Vec::new());
    };
    let size = Size {
        width: image.width(),
        height: image.height(),
    };
    let mut bytes = Vec::new();
    DynamicImage::ImageRgba8(image.clone()).write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)?;
    let file = Hash::of(&bytes);
    let mut ops = vec![Op::AddFile { bytes }];
    // An earlier restored base goes; the new one takes its place.
    let earlier = page_view.layers.iter().position(|layer| {
        layer
            .attributes
            .get("restore")
            .and_then(|restore| restore.get("base"))
            .and_then(serde_json::Value::as_bool)
            == Some(true)
    });
    if let Some(at) = earlier {
        ops.push(Op::RemoveLayer {
            layer: page_view.layers[at].id.into(),
        });
    }
    let had_background = page_view.background.is_some();
    let resized = page_view.size != size;
    if resized {
        ops.push(Op::ResizePage {
            page: page.into(),
            size,
        });
    }
    // Where the restored base sits: above the Original layer a resize
    // left at the bottom, else at the bottom itself.
    let index = match (earlier, resized && had_background) {
        (Some(at), _) => at,
        (None, true) => 1,
        (None, false) => {
            usize::from(page_view.layers.first().is_some_and(|layer| {
                layer
                    .attributes
                    .get("restore")
                    .and_then(|restore| restore.get("original"))
                    .and_then(serde_json::Value::as_bool)
                    == Some(true)
            }))
        }
    };
    let mut attributes = BTreeMap::new();
    attributes.insert(
        "restore".to_owned(),
        BTreeMap::from([
            ("base".to_owned(), json!(true)),
            (
                "models".to_owned(),
                json!(chain.iter().map(|model| model.id()).collect::<Vec<_>>()),
            ),
            (
                "licenses".to_owned(),
                json!(chain
                    .iter()
                    .map(|model| model.license())
                    .collect::<Vec<_>>()),
            ),
        ]),
    );
    attributes.insert(
        "c2pa".to_owned(),
        BTreeMap::from([(
            "restore".to_owned(),
            action(
                "c2pa.edited",
                &chain
                    .iter()
                    .map(|model| model.id())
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
        index,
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
            vec![RestoreModel::Dejpg, RestoreModel::AnimeSharp]
        );
        let clean = RestorerConfig {
            preset: RestorePreset::Clean,
            ..config.clone()
        };
        assert_eq!(clean.chain(), vec![RestoreModel::Dejpg]);
        let custom = RestorerConfig {
            preset: RestorePreset::Custom,
            models: vec![RestoreModel::Dehalftone, RestoreModel::UltraSharp],
            ..config
        };
        assert_eq!(
            custom.chain(),
            vec![RestoreModel::Dehalftone, RestoreModel::UltraSharp]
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
