use base64::Engine as _;
use icu_properties::{CodePointMapData, props::Script};
use image::DynamicImage;
use koharu_llm::{
    AgentBuilder, Size,
    rig::{
        completion::{
            CompletionRequest, Message,
            message::{DocumentSourceKind, Image, ImageMediaType, UserContent},
        },
        driver::DynModel,
        operation::Completion,
    },
};
use koharu_ml::{
    baberu_ocr::BaberuOcr, hayai_ocr::HayaiOcr, manga_ocr_ar::MangaOcrAr, western_ocr::WesternOcr,
};
use koharu_runtime::Device;
use serde::{Deserialize, Serialize};
use strum::{Display, VariantArray};

/// The recognizers, by id in the section and by name.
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
    #[strum(to_string = "Hayai OCR")]
    HayaiOcr,
    /// sorryhyun's manga fine-tune of PaddleOCR-VL 1.8, for Japanese,
    /// Korean and Chinese manga lettering. It is not a western recognizer:
    /// RapidOCR remains the latin-script path. Apache-2.0 weights, local
    /// GGUF on llama.cpp, downloaded on first use.
    #[strum(to_string = "PaddleOCR-VL 1.8 Manga (japonés/coreano/chino)")]
    PaddleOcrVl,
    /// RapidOCR's PP-OCRv5 latin recognizer: English, Spanish, French and
    /// the other latin-script languages, local and fast.
    #[default]
    #[strum(to_string = "RapidOCR PP-OCRv5 (occidental)")]
    RapidOcr,
    /// Surya OCR 2.5, a small VLM trained for document OCR and layout, run
    /// locally on llama.cpp. Its weights are modified OpenRAIL-M (free for
    /// research, personal use and startups under $5M) and download on
    /// first use.
    #[strum(to_string = "Surya OCR 2.5")]
    SuryaOcr,
    /// Qwen3-VL 4B as a rescue reader: slower, but it reads lettering the
    /// dedicated recognizers give up on.
    #[strum(to_string = "Qwen3-VL 4B")]
    VisionOcr,
    /// Mistral OCR in the cloud, BYOK: only each block's crop leaves the
    /// machine, under the user's own API key from Opciones → Proveedores.
    #[strum(to_string = "Mistral OCR nube")]
    MistralOcr,
}

impl Recognizer {
    /// The catalog model this recognizer loads, for the ones that run on
    /// the local llama.cpp engine; the rest load their own weights or call
    /// the cloud.
    fn catalog_id(self) -> Option<&'static str> {
        match self {
            Self::PaddleOcrVl => Some("paddleocr-vl-1.8-manga"),
            Self::SuryaOcr => Some("surya-ocr-2.5"),
            Self::VisionOcr => Some("qwen3-vl-4b"),
            Self::MangaOcrAr
            | Self::BaberuOcr
            | Self::HayaiOcr
            | Self::RapidOcr
            | Self::MistralOcr => None,
        }
    }
}

/// A recognizer, loaded.
pub(super) type Model = Box<dyn Recognize + Send>;

/// One block read: its text and, when the recognizer reports one, how
/// sure it was (0..=1) with the words it read least surely. A recognizer
/// that reports no confidence leaves both empty; none is invented.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Reading {
    pub text: String,
    pub confidence: Option<f32>,
    pub low_words: Vec<(String, f32)>,
}

impl From<String> for Reading {
    fn from(text: String) -> Self {
        Self {
            text,
            confidence: None,
            low_words: Vec::new(),
        }
    }
}

pub(super) trait Recognize {
    /// Each image read, in order.
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>>;

    /// The language it reads, as a BCP 47 tag: `und` for one that reads
    /// several and doesn't say which.
    fn language(&self) -> &'static str;
}

impl Recognize for MangaOcrAr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        Ok(MangaOcrAr::inference(self, images)?
            .into_iter()
            .map(Reading::from)
            .collect())
    }

    fn language(&self) -> &'static str {
        "ja"
    }
}

impl Recognize for BaberuOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        Ok(BaberuOcr::inference(self, images)?
            .into_iter()
            .map(Reading::from)
            .collect())
    }

    fn language(&self) -> &'static str {
        "ja"
    }
}

impl Recognize for HayaiOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        Ok(HayaiOcr::inference(self, images)?
            .into_iter()
            .map(Reading::from)
            .collect())
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

impl Recognize for WesternOcr {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        Ok(WesternOcr::inference(self, images)?
            .into_iter()
            .map(|reading| Reading {
                text: reading.text,
                confidence: reading.confidence,
                low_words: reading.low_words,
            })
            .collect())
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

/// A vision model asked to transcribe each crop, on the local llama.cpp
/// engine: Surya, trained for it, and Qwen3-VL as the rescue.
struct Vision {
    model: DynModel<Completion>,
}

impl Vision {
    async fn load(id: &str) -> anyhow::Result<Self> {
        let size = Size {
            sequences: 1,
            // A block's crop and its transcription, not a conversation.
            context: 8192,
            images: true,
        };
        Ok(Self {
            model: koharu_llm::connect(&format!("koharu/{id}"), size).await?,
        })
    }
}

impl Recognize for Vision {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        // This runs on the GPU thread, not the runtime's, so the prompts
        // wait on a runtime of their own; the engine itself decodes on
        // its own thread either way.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        runtime.block_on(async {
            let mut texts = Vec::with_capacity(images.len());
            for image in images {
                let message = Message::from(vec![
                    UserContent::Image(Image {
                        data: DocumentSourceKind::Base64(jpeg(image)?),
                        media_type: Some(ImageMediaType::JPEG),
                        detail: None,
                        native: None,
                    }),
                    UserContent::text(
                        "Transcribe all the text in this image exactly as written, \
                         in reading order. Keep the original language, spelling, \
                         punctuation and line breaks. Output only the transcription, \
                         with no explanation, markup or translation. If there is no \
                         text, output nothing.",
                    ),
                ]);
                let answer = AgentBuilder::new(self.model.clone())
                    .temperature(0.0)
                    .build()
                    .prompt(message)
                    .await
                    .map_err(|error| anyhow::anyhow!("vision OCR failed: {error}"))?;
                texts.push(Reading::from(plain(&answer.output())));
            }
            Ok(texts)
        })
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

/// PaddleOCR-VL's manga fine-tune, used as its card has it: one crop at a
/// time, the crop as PNG and the prompt `OCR:` for its main text. Adapted
/// from Koharu bae7849 + 33df1ec to this fork's synchronous recognizer
/// boundary, so western recognizers and corrections keep their structure.
struct PaddleOcrVl {
    model: DynModel<Completion>,
}

impl PaddleOcrVl {
    async fn load(id: &str) -> anyhow::Result<Self> {
        let size = Size {
            sequences: 1,
            context: 4096,
            images: true,
        };
        Ok(Self {
            model: koharu_llm::connect(&format!("koharu/{id}"), size).await?,
        })
    }
}

impl Recognize for PaddleOcrVl {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        runtime.block_on(async {
            let mut texts = Vec::with_capacity(images.len());
            for image in images {
                let mut png = Vec::new();
                image.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)?;
                let content = vec![
                    UserContent::Image(Image {
                        data: DocumentSourceKind::Raw(png),
                        media_type: Some(ImageMediaType::PNG),
                        detail: None,
                        native: None,
                    }),
                    UserContent::text("OCR:"),
                ];
                let request = CompletionRequest::new(Message::User { content });
                let answer = self
                    .model
                    .call(request)
                    .await
                    .map_err(|error| anyhow::anyhow!("PaddleOCR-VL failed: {error}"))?;
                texts.push(Reading::from(paddle_plain(&answer.text())));
            }
            Ok(texts)
        })
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

/// Mistral OCR in the cloud: one request per block, its crop as a JPEG data
/// URI, the key from Opciones → Proveedores and never logged.
struct Mistral {
    key: String,
    /// The API root, without a trailing `/v1`.
    base: String,
    client: reqwest::blocking::Client,
}

impl Mistral {
    async fn load() -> anyhow::Result<Self> {
        let (key, base) = koharu_llm::mistral_access().await?.ok_or_else(|| {
            anyhow::anyhow!(
                "Mistral OCR necesita tu clave: configúrala en Opciones → \
                 Proveedores → Mistral AI (la misma de traducción)"
            )
        })?;
        Ok(Self {
            key,
            base: base
                .trim_end_matches('/')
                .trim_end_matches("/v1")
                .to_owned(),
            client: reqwest::blocking::Client::builder()
                .timeout(std::time::Duration::from_secs(120))
                .build()?,
        })
    }
}

impl Recognize for Mistral {
    fn inference(&self, images: &[DynamicImage]) -> anyhow::Result<Vec<Reading>> {
        images
            .iter()
            .map(|image| {
                let body = serde_json::json!({
                    "model": "mistral-ocr-latest",
                    "document": {
                        "type": "image_url",
                        "image_url": format!("data:image/jpeg;base64,{}", jpeg(image)?),
                    },
                    "include_image_base64": false,
                });
                let response = self
                    .client
                    .post(format!("{}/v1/ocr", self.base))
                    .bearer_auth(&self.key)
                    .json(&body)
                    .send()
                    .map_err(|error| anyhow::anyhow!("Mistral OCR request failed: {error}"))?;
                let status = response.status();
                let value: serde_json::Value = response
                    .json()
                    .map_err(|error| anyhow::anyhow!("Mistral OCR answered {status}: {error}"))?;
                anyhow::ensure!(
                    status.is_success(),
                    "Mistral OCR answered {status}: {}",
                    value
                        .get("message")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("no message")
                );
                Ok(Reading::from(markdown_text(&value)))
            })
            .collect()
    }

    fn language(&self) -> &'static str {
        "und"
    }
}

/// PaddleOCR-VL's answer as plain text: furigana in `<rt>…</rt>` goes, and
/// printed lines join with nothing between Japanese/Chinese lines and with
/// a space between Korean or latin ones, as upstream does.
fn paddle_plain(read: &str) -> String {
    let mut pieces = read.split("<rt>");
    let text: String = pieces
        .next()
        .into_iter()
        .chain(pieces.map(|piece| piece.split_once("</rt>").map_or("", |(_, after)| after)))
        .collect();
    let scripts = CodePointMapData::<Script>::new();
    let unspaced = text.chars().any(|c| {
        matches!(
            scripts.get(c),
            Script::Han | Script::Hiragana | Script::Katakana
        )
    });
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    lines.join(if unspaced { "" } else { " " })
}

/// A crop as JPEG in base 64, small lettering doubled so a vision model
/// sees it at a readable size, and never wider than 1600 px.
fn jpeg(image: &DynamicImage) -> anyhow::Result<String> {
    let (width, height) = (image.width(), image.height());
    let scaled = if width.max(height) < 640 {
        image.resize(width * 2, height * 2, image::imageops::FilterType::Lanczos3)
    } else if width.max(height) > 1600 {
        image.thumbnail(1600, 1600)
    } else {
        image.clone()
    };
    let mut bytes = Vec::new();
    scaled.to_rgb8().write_to(
        &mut std::io::Cursor::new(&mut bytes),
        image::ImageFormat::Jpeg,
    )?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// A vision model's answer as plain text: Surya writes HTML blocks, and a
/// rescue model may wrap its transcription in a code fence.
fn plain(answer: &str) -> String {
    let answer = answer.trim();
    let answer = answer
        .strip_prefix("```")
        .and_then(|rest| rest.split_once('\n').map(|(_, body)| body))
        .and_then(|body| body.strip_suffix("```"))
        .unwrap_or(answer);
    let mut text = String::with_capacity(answer.len());
    let mut tag = false;
    for character in answer.chars() {
        match character {
            '<' => tag = true,
            '>' => {
                tag = false;
                text.push('\n');
            }
            _ if !tag => text.push(character),
            _ => {}
        }
    }
    let text = text
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The text of a Mistral OCR answer: each page's markdown, its embedded
/// image references dropped.
fn markdown_text(value: &serde_json::Value) -> String {
    let mut lines = Vec::new();
    if let Some(pages) = value.get("pages").and_then(serde_json::Value::as_array) {
        for page in pages {
            if let Some(markdown) = page.get("markdown").and_then(serde_json::Value::as_str) {
                lines.extend(
                    markdown
                        .lines()
                        .map(str::trim)
                        .filter(|line| !line.is_empty() && !line.starts_with("!["))
                        .map(str::to_owned),
                );
            }
        }
    }
    lines.join("\n")
}

pub(super) async fn load(model: Recognizer, device: &'static Device) -> anyhow::Result<Model> {
    let catalog_id = model.catalog_id();
    Ok(match model {
        Recognizer::MangaOcrAr => Box::new(MangaOcrAr::load(device).await?),
        Recognizer::BaberuOcr => Box::new(BaberuOcr::load(device).await?),
        Recognizer::HayaiOcr => Box::new(HayaiOcr::load(device).await?),
        Recognizer::PaddleOcrVl => Box::new(
            PaddleOcrVl::load(catalog_id.expect("PaddleOCR-VL loads a catalog model")).await?,
        ),
        Recognizer::RapidOcr => Box::new(WesternOcr::load(device).await?),
        Recognizer::SuryaOcr | Recognizer::VisionOcr => Box::new(
            Vision::load(catalog_id.expect("a vision recognizer loads a catalog model")).await?,
        ),
        Recognizer::MistralOcr => Box::new(Mistral::load().await?),
    })
}

#[cfg(test)]
mod tests {
    use strum::VariantArray as _;

    use super::{Recognizer, markdown_text, paddle_plain, plain};

    /// Every recognizer that loads a catalog model names one the catalog
    /// holds, so picking it cannot fail with «the catalog has no …» as
    /// Surya and Qwen3-VL did when their entries were missing.
    #[test]
    fn catalog_recognizers_are_catalogued() {
        for recognizer in Recognizer::VARIANTS {
            if let Some(id) = recognizer.catalog_id() {
                assert!(
                    koharu_llm::catalogued(id),
                    "{recognizer} loads {id}, which the catalog has not"
                );
            }
        }
    }

    #[test]
    fn surya_html_becomes_plain_text() {
        let answer = "<div data-label=\"Text\"><p>Born in Segovia, Spain in 1975.</p>\
                      <p>Andrés &amp; Mike</p></div>";
        assert_eq!(
            plain(answer),
            "Born in Segovia, Spain in 1975.\nAndrés & Mike"
        );
    }

    #[test]
    fn a_fenced_transcription_is_unwrapped() {
        assert_eq!(plain("```text\nHELLO\nWORLD\n```"), "HELLO\nWORLD");
        assert_eq!(plain("  HELLO  "), "HELLO");
    }

    #[test]
    fn paddle_plain_drops_furigana_and_joins_lines() {
        assert_eq!(paddle_plain("漢字<rt>かんじ</rt>\nです"), "漢字です");
        assert_eq!(paddle_plain("안녕\n하세요"), "안녕 하세요");
    }

    #[test]
    fn mistral_markdown_drops_image_references() {
        let value = serde_json::json!({
            "pages": [{"markdown": "CREATOR BIOS\n\n![img-0.jpeg](img-0.jpeg)\nMike Johnson"}]
        });
        assert_eq!(markdown_text(&value), "CREATOR BIOS\nMike Johnson");
        assert_eq!(markdown_text(&serde_json::json!({})), "");
    }
}
