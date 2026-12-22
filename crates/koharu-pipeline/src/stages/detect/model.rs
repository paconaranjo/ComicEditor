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

/// The detector, the shadow model when the choice runs one, and with
/// `style`, the font model that reads the style of the lettering the
/// detector finds.
pub(super) async fn load(
    model: Detector,
    style: bool,
    device: &'static Device,
) -> anyhow::Result<(
    KoharuLayoutHighres,
    Option<ComicLayout>,
    Option<Ogkalu>,
    Option<YuzuMarkerFontDetection>,
)> {
    let layout = KoharuLayoutHighres::load(device).await?;
    let shadow = match model.shadow() {
        true => Some(ComicLayout::load().await?),
        false => None,
    };
    let text = match model.complete() {
        true => Some(Ogkalu::load().await?),
        false => None,
    };
    let fonts = match style {
        true => Some(YuzuMarkerFontDetection::load(device).await?),
        false => None,
    };
    Ok((layout, shadow, text, fonts))
}
