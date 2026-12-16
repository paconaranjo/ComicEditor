use image::DynamicImage;
use koharu_ml::{
    baberu_ocr::BaberuOcr, hayai_ocr::HayaiOcr, manga_ocr_ar::MangaOcrAr,
    western_ocr::WesternOcr,
};
use koharu_runtime::Device;
use serde::{Deserialize, Serialize};
use strum::{Display, VariantArray};

/// The recognizers, by id in the section and by name. The last three are
/// prepared options: selectable, but their engines are not integrated yet,
/// so loading one fails with what is missing instead of reading badly.
#[derive(
    Clone, Copy, Debug, Default, Display, Eq, Hash, PartialEq, Serialize, Deserialize, VariantArray,
)]
#[serde(rename_all = "kebab-case")]
#[derive(specta::Type)]
pub enum Recognizer {
    #[strum(to_string = "Manga OCR AR")]
    MangaOcrAr,
    #[strum(to_string = "Baberu OCR")]
    BaberuOcr,
    #[default]
    #[strum(to_string = "Hayai OCR")]
    HayaiOcr,
    /// RapidOCR's PP-OCRv5 latin recognizer: English, Spanish, French and
    /// the other latin-script languages, local and fast.
    #[strum(to_string = "RapidOCR PP-OCRv5 (occidental)")]
    RapidOcr,
    #[strum(to_string = "Surya OCR (preparado)")]
    SuryaOcr,
    #[strum(to_string = "Qwen3-VL / GLM-OCR (preparado)")]
    VisionOcr,
    /// Mistral OCR in the cloud, BYOK: only the block image would leave the
    /// machine, under the user's own API key.
    #[strum(to_string = "Mistral OCR nube BYOK (preparado)")]
    MistralOcr,
}

/// A recognizer, loaded.
pub(super) type Model = Box<dyn Recognize + Send>;

pub(super) trait Recognize {
    /// Each image's text, in order.
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<String>>;

    /// The language it reads, as a BCP 47 tag: `und` for one that reads
    /// several and doesn't say which.
    fn language(&self) -> &'static str;
}

impl Recognize for MangaOcrAr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<String>> {
        MangaOcrAr::inference(self, images)
    }

    fn language(&self) -> &'static str {
        "ja"
    }
}

impl Recognize for BaberuOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<String>> {
        BaberuOcr::inference(self, images)
    }

    fn language(&self) -> &'static str {
        "ja"
    }
}

impl Recognize for HayaiOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<String>> {
        HayaiOcr::inference(self, images)
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

impl Recognize for WesternOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<String>> {
        WesternOcr::inference(self, images)
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

pub(super) async fn load(model: Recognizer, device: &'static Device) -> anyhow::Result<Model> {
    Ok(match model {
        Recognizer::MangaOcrAr => Box::new(MangaOcrAr::load(device).await?),
        Recognizer::BaberuOcr => Box::new(BaberuOcr::load(device).await?),
        Recognizer::HayaiOcr => Box::new(HayaiOcr::load(device).await?),
        Recognizer::RapidOcr => Box::new(WesternOcr::load(device).await?),
        Recognizer::SuryaOcr => anyhow::bail!(
            "Surya OCR está preparado como segunda opción occidental, pero su motor \
             (layout y líneas) aún no está integrado; usa RapidOCR PP-OCRv5"
        ),
        Recognizer::VisionOcr => anyhow::bail!(
            "Qwen3-VL / GLM-OCR está preparado como rescate avanzado, pero aún no está \
             integrado como reconocedor; usa RapidOCR PP-OCRv5"
        ),
        Recognizer::MistralOcr => anyhow::bail!(
            "Mistral OCR (nube, BYOK) está preparado, pero aún no está integrado: \
             la clave se configura en Opciones → Proveedores → Mistral AI (la misma \
             de traducción, guardada cifrada y nunca en el log) y solo se enviaría \
             la imagen de cada bloque; usa RapidOCR PP-OCRv5"
        ),
    })
}
