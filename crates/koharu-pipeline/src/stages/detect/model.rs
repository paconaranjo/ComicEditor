use std::future::Future;

use koharu_ml::comic_layout::ComicLayout;
use koharu_ml::koharu_layout_highres::KoharuLayoutHighres;
use koharu_ml::ogkalu::Ogkalu;
use koharu_ml::yuzumarker_font_detection::YuzuMarkerFontDetection;
use koharu_runtime::Device;
use serde::{Deserialize, Serialize};
use strum::{Display, VariantArray};

/// The detectors, by id in the section and by name.
#[derive(
    Clone, Copy, Debug, Default, Display, Eq, Hash, PartialEq, Serialize, Deserialize, VariantArray,
)]
#[serde(rename_all = "kebab-case")]
#[derive(specta::Type)]
pub enum Detector {
    #[default]
    #[strum(to_string = "Koharu Layout HighRes")]
    KoharuLayoutHighres,
    /// Koharu still detects; meangrinch's western layout model runs
    /// beside it in shadow and only reports the regions it finds, so
    /// OCR, cleanup, numbering, and PSD export are untouched while
    /// the two are compared on western pages. Its weights are
    /// academic and non-commercial only, which the selector says.
    #[strum(to_string = "Koharu + occidental en sombra (no comercial)")]
    KoharuWesternShadow,
    /// The western layout model plus ogkalu's text boxes — together
    /// they cover balloons, narration, sound effects, panels, and
    /// text — still in shadow beside Koharu while the fusion is
    /// compared on western pages. The layout model's weights are
    /// academic and non-commercial only, which the selector says;
    /// ogkalu's are Apache-2.0.
    #[strum(to_string = "Occidental Completo (sombra, no comercial)")]
    OccidentalCompleto,
}

impl Detector {
    /// Whether the western layout model also runs, in shadow.
    pub(super) fn shadow(self) -> bool {
        matches!(self, Self::KoharuWesternShadow | Self::OccidentalCompleto)
    }

    /// Whether ogkalu also runs, completing the western layout with
    /// the text it cannot see.
    pub(super) fn complete(self) -> bool {
        matches!(self, Self::OccidentalCompleto)
    }
}

/// A shadow model, or the warning saying why it could not load. A
/// shadow failure is data, never an error: Koharu's detection is the
/// page's result either way, and the warning is what Actividad shows
/// instead of the comparison summary.
pub(super) type Shadow<T> = Result<T, String>;

/// Runs shadow work, turning its failure into the warning Actividad
/// shows while Koharu's layers are applied as usual.
pub(super) fn isolate<T>(what: &str, work: impl FnOnce() -> anyhow::Result<T>) -> Shadow<T> {
    work().map_err(|error| warning(what, &error))
}

/// The same isolation for loading a shadow model.
pub(super) async fn isolate_async<T>(
    what: &str,
    work: impl Future<Output = anyhow::Result<T>>,
) -> Shadow<T> {
    work.await.map_err(|error| warning(what, &error))
}

fn warning(what: &str, error: &anyhow::Error) -> String {
    format!("{what} ({error:#}); la detección de Koharu sigue sin la comparación en sombra")
}

/// The detector, the shadow model when the choice runs one, and with
/// `style`, the font model that reads the style of the lettering the
/// detector finds. Only Koharu and the font model can fail the load:
/// a shadow model that cannot load comes back as its warning.
pub(super) async fn load(
    model: Detector,
    style: bool,
    device: &'static Device,
) -> anyhow::Result<(
    KoharuLayoutHighres,
    Option<Shadow<ComicLayout>>,
    Option<Shadow<Ogkalu>>,
    Option<YuzuMarkerFontDetection>,
)> {
    let layout = KoharuLayoutHighres::load(device).await?;
    let shadow = match model.shadow() {
        true => {
            Some(isolate_async("occidental en sombra no pudo cargarse", ComicLayout::load()).await)
        }
        false => None,
    };
    let text = match model.complete() {
        true => Some(isolate_async("ogkalu en sombra no pudo cargarse", Ogkalu::load()).await),
        false => None,
    };
    let fonts = match style {
        true => Some(YuzuMarkerFontDetection::load(device).await?),
        false => None,
    };
    Ok((layout, shadow, text, fonts))
}

#[cfg(test)]
mod tests {
    use anyhow::bail;

    use super::*;

    /// A shadow failure becomes a warning and the main result stands:
    /// detection applies Koharu's layers either way.
    #[test]
    fn shadow_failure_becomes_a_warning_and_the_main_result_stands() {
        let main = vec!["globo", "texto"];
        let shadow: Shadow<()> = isolate("occidental en sombra no pudo ejecutarse", || {
            bail!("sin modelo")
        });
        assert_eq!(main, vec!["globo", "texto"]);
        let warning = shadow.unwrap_err();
        assert!(warning.contains("no pudo ejecutarse"), "{warning}");
        assert!(warning.contains("sin modelo"), "{warning}");
        assert!(
            warning.contains("la detección de Koharu sigue"),
            "{warning}"
        );
    }

    #[test]
    fn shadow_success_passes_through() {
        let shadow = isolate("occidental en sombra no pudo ejecutarse", || Ok(3));
        assert_eq!(shadow.unwrap(), 3);
    }
}
