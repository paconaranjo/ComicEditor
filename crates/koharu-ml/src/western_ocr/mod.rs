//! Western OCR: RapidOCR's PP-OCRv5 latin recognizer (English, Spanish,
//! French and the other latin-script languages), run with ONNX Runtime.
//! Blocks arrive already detected, so this splits each crop into text lines
//! by ink projection and reads line by line, instead of running a second
//! text detector over the page.
//!
//! Models: https://huggingface.co/monkt/paddleocr-onnx (Apache-2.0,
//! PP-OCRv5 latin recognition), downloaded on first use like every model.

use anyhow::{Context, Result, ensure};
use image::{DynamicImage, GrayImage, imageops::FilterType};
use koharu_runtime::Repository;
use std::sync::{Mutex, OnceLock};

const REPOSITORY: Repository = Repository::model(
    "monkt/paddleocr-onnx",
    "7b02d0a30a07ba2b92ad1ff5a8941ae2c633de65",
);

/// The recognizer's input height.
const HEIGHT: u32 = 48;

pub struct WesternOcr {
    session: Mutex<ort::session::Session>,
    dictionary: Vec<String>,
}

/// One crop read: its text, the recognizer's mean confidence over the
/// characters it emitted (0..=1), and the words it read least surely.
/// Confidence is the CTC softmax probability of each emitted character,
/// averaged; a word's is its least sure character's.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub text: String,
    pub confidence: Option<f32>,
    pub low_words: Vec<(String, f32)>,
}

/// A word read below this is worth a reviewer's eye.
pub const LOW_WORD: f32 = 0.6;

/// Loads ONNX Runtime once, from `ORT_DYLIB_PATH` or beside the executable.
/// It is never linked into the app: the prebuilt static library carries the
/// dynamic MSVC runtime, which cannot link beside CEF's static one.
pub(crate) fn init_runtime() -> Result<()> {
    static RUNTIME: OnceLock<std::result::Result<(), String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            let name = if cfg!(windows) {
                "onnxruntime.dll"
            } else if cfg!(target_os = "macos") {
                "libonnxruntime.dylib"
            } else {
                "libonnxruntime.so"
            };
            // Beside the executable (Windows, dev builds), in the macOS
            // app bundle's Resources, or in the Linux package's lib
            // folder, wherever the bundler put the runtime.
            let candidates = std::env::current_exe()
                .ok()
                .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf))
                .map(|folder| {
                    vec![
                        folder.join(name),
                        folder.join("../Resources").join(name),
                        folder.join("../lib/ComicEditor").join(name),
                    ]
                })
                .unwrap_or_default();
            let path = std::env::var_os("ORT_DYLIB_PATH")
                .map(std::path::PathBuf::from)
                .or_else(|| candidates.into_iter().find(|path| path.is_file()))
                .ok_or_else(|| {
                    format!(
                        "{name} (ONNX Runtime 1.22.x) was not found beside the executable; \
                         set ORT_DYLIB_PATH to its path"
                    )
                })?;
            ort::init_from(path.to_string_lossy().into_owned())
                .commit()
                .map(|_| ())
                .map_err(|error| format!("couldn't load {}: {error}", path.display()))
        })
        .clone()
        .map_err(anyhow::Error::msg)
}

impl WesternOcr {
    pub async fn load(_device: &crate::Device) -> Result<Self> {
        let [model, dictionary] = REPOSITORY
            .resolve(["languages/latin/rec.onnx", "languages/latin/dict.txt"])
            .await
            .context("failed to resolve PP-OCRv5 latin's files")?;
        let dictionary: Vec<String> = fs_err::read_to_string(&dictionary)?
            .lines()
            .map(str::to_owned)
            .collect();
        let dictionary = with_space(dictionary);
        ensure!(!dictionary.is_empty(), "PP-OCRv5 latin dictionary is empty");
        init_runtime()?;
        let session = ort::session::Session::builder()
            .map_err(|error| anyhow::anyhow!("{error}"))?
            .commit_from_file(&model)
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        Ok(Self {
            session: Mutex::new(session),
            dictionary,
        })
    }

    /// Each crop read, its lines joined with spaces.
    pub fn inference(&self, images: &[DynamicImage]) -> Result<Vec<Reading>> {
        images
            .iter()
            .map(|image| {
                let mut lines = Vec::new();
                let mut weighted = 0f32;
                let mut characters = 0usize;
                let mut low_words = Vec::new();
                for line in text_lines(image) {
                    let reading = self.recognize(&line)?;
                    let text = reading
                        .text
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    if text.is_empty() {
                        continue;
                    }
                    if let Some(confidence) = reading.confidence {
                        let count = text.chars().filter(|c| !c.is_whitespace()).count();
                        weighted += confidence * count as f32;
                        characters += count;
                    }
                    low_words.extend(reading.low_words);
                    lines.push(text);
                }
                Ok(Reading {
                    text: lines.join(" "),
                    confidence: (characters > 0).then_some(weighted / characters as f32),
                    low_words,
                })
            })
            .collect()
    }

    fn recognize(&self, line: &GrayImage) -> Result<Reading> {
        let width = ((line.width() * HEIGHT) / line.height().max(1)).clamp(16, 2048);
        let resized = image::imageops::resize(line, width, HEIGHT, FilterType::Triangle);
        let mut input = vec![0f32; 3 * (HEIGHT * width) as usize];
        for (x, y, pixel) in resized.enumerate_pixels() {
            let value = (f32::from(pixel[0]) / 255.0 - 0.5) / 0.5;
            for channel in 0..3 {
                input[channel * (HEIGHT * width) as usize + (y * width + x) as usize] = value;
            }
        }
        let tensor = ort::value::Tensor::from_array((
            [1usize, 3, HEIGHT as usize, width as usize],
            input.into_boxed_slice(),
        ))
        .map_err(|error| anyhow::anyhow!("{error}"))?;
        let mut session = self
            .session
            .lock()
            .map_err(|_| anyhow::anyhow!("western OCR session lock poisoned"))?;
        let outputs = session
            .run(ort::inputs![tensor])
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| anyhow::anyhow!("{error}"))?;
        ensure!(shape.len() == 3, "PP-OCRv5 output shape {shape:?}");
        let (steps, classes) = (shape[1] as usize, shape[2] as usize);
        ensure!(
            classes == self.dictionary.len() + 1,
            "PP-OCRv5 emits {classes} classes for a {}-entry dictionary",
            self.dictionary.len()
        );
        Ok(ctc_decode(data, steps, classes, &self.dictionary))
    }
}

/// PP-OCR's dictionary file lists every class except blank and space:
/// the model emits `dictionary + 2` classes, blank first and space last
/// (PaddleOCR's `use_space_char`). Without appending it, the space class
/// falls off the end of the dictionary and every word glues to the next
/// ("BorninSegovia,Spainin1975").
fn with_space(mut dictionary: Vec<String>) -> Vec<String> {
    if !dictionary.iter().any(|entry| entry == " ") {
        dictionary.push(" ".to_owned());
    }
    dictionary
}

/// CTC greedy decode: blank is class 0, dictionary entry `i` is class
/// `i + 1`, and a repeated class with no blank between counts once. The
/// winning class's probability is kept per emitted character, so the
/// reading carries how sure the recognizer was, word by word.
fn ctc_decode(data: &[f32], steps: usize, classes: usize, dictionary: &[String]) -> Reading {
    let mut text = String::new();
    let mut sure: Vec<f32> = Vec::new();
    let mut last = 0usize;
    for step in 0..steps {
        let row = &data[step * classes..(step + 1) * classes];
        let (best, probability) = row
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map_or((0, 0.0), |(index, value)| (index, *value));
        if best != 0
            && best != last
            && let Some(entry) = dictionary.get(best - 1)
        {
            text.push_str(entry);
            sure.extend(std::iter::repeat_n(
                probability.clamp(0.0, 1.0),
                entry.chars().count(),
            ));
        }
        last = best;
    }
    let letters: Vec<f32> = text
        .chars()
        .zip(&sure)
        .filter(|(c, _)| !c.is_whitespace())
        .map(|(_, value)| *value)
        .collect();
    let confidence =
        (!letters.is_empty()).then_some(letters.iter().sum::<f32>() / letters.len() as f32);
    let mut low_words = Vec::new();
    let mut word = String::new();
    let mut least = 1f32;
    for (c, value) in text.chars().zip(&sure).chain([(' ', &1.0)]) {
        if c.is_whitespace() {
            if !word.is_empty() && least < LOW_WORD {
                low_words.push((std::mem::take(&mut word), least));
            } else {
                word.clear();
            }
            least = 1.0;
        } else {
            word.push(c);
            least = least.min(*value);
        }
    }
    Reading {
        text,
        confidence,
        low_words,
    }
}

/// Splits a crop into horizontal text lines. Ink is whatever differs from
/// the crop's median, so white lettering on a dark credits page and black
/// lettering on a white balloon both work.
fn text_lines(image: &DynamicImage) -> Vec<GrayImage> {
    let gray = image.to_luma8();
    let (width, height) = gray.dimensions();
    if width == 0 || height == 0 {
        return Vec::new();
    }
    let mut counts = [0usize; 256];
    for pixel in gray.pixels() {
        counts[usize::from(pixel[0])] += 1;
    }
    let middle = gray.pixels().len() / 2;
    let mut seen = 0;
    let mut median = u8::MAX;
    for (value, count) in counts.into_iter().enumerate() {
        seen += count;
        if seen > middle {
            median = value as u8;
            break;
        }
    }
    // A row holds ink when enough of it stands away from the background.
    let ink_row: Vec<bool> = (0..height)
        .map(|y| {
            let ink = (0..width)
                .filter(|x| gray.get_pixel(*x, y)[0].abs_diff(median) > 48)
                .count();
            ink * 200 >= width as usize
        })
        .collect();
    let mut lines = Vec::new();
    let mut start: Option<u32> = None;
    let mut gap = 0u32;
    for y in 0..=height {
        let ink = y < height && ink_row[y as usize];
        match (start, ink) {
            (None, true) => start = Some(y),
            (Some(_), true) => gap = 0,
            (Some(top), false) => {
                gap += 1;
                // Two blank rows end a line; one can be a descender gap.
                if gap >= 2 || y == height {
                    let bottom = y + 1 - gap;
                    if bottom > top + 3 {
                        lines.push(crop_line(&gray, top, bottom, median));
                    }
                    start = None;
                    gap = 0;
                }
            }
            (None, false) => {}
        }
    }
    if lines.is_empty() {
        lines.push(gray);
    }
    lines
}

/// One line's crop, trimmed to its ink columns with a small margin, and
/// inverted when the lettering is light on dark: the recognizer expects
/// dark text on light ground.
fn crop_line(gray: &GrayImage, top: u32, bottom: u32, median: u8) -> GrayImage {
    let width = gray.width();
    let ink_column = |x: u32| (top..bottom).any(|y| gray.get_pixel(x, y)[0].abs_diff(median) > 48);
    let left = (0..width)
        .find(|x| ink_column(*x))
        .unwrap_or(0)
        .saturating_sub(4);
    let right = (0..width)
        .rev()
        .find(|x| ink_column(*x))
        .map_or(width, |x| (x + 5).min(width));
    let top = top.saturating_sub(2);
    let bottom = (bottom + 2).min(gray.height());
    let mut line =
        image::imageops::crop_imm(gray, left, top, right - left, bottom - top).to_image();
    if median < 128 {
        image::imageops::invert(&mut line);
    }
    line
}

#[cfg(test)]
mod tests {
    use super::{ctc_decode, text_lines, with_space};
    use image::{DynamicImage, GrayImage, Luma};

    #[test]
    fn ctc_collapses_repeats_and_blanks() {
        let dictionary: Vec<String> = ["a", "b", " "].iter().map(|s| s.to_string()).collect();
        // a a blank a b, as one-hot rows over 4 classes.
        let mut data = vec![0f32; 5 * 4];
        for (step, class) in [1usize, 1, 0, 1, 2].into_iter().enumerate() {
            data[step * 4 + class] = 1.0;
        }
        assert_eq!(ctc_decode(&data, 5, 4, &dictionary).text, "aab");
    }

    #[test]
    fn space_is_the_last_class() {
        // The latin dictionary has no space entry; the model's last class
        // is space and must decode, not glue words together.
        let dictionary = with_space(vec![
            "B".into(),
            "o".into(),
            "r".into(),
            "n".into(),
            "i".into(),
        ]);
        assert_eq!(dictionary.last().map(String::as_str), Some(" "));
        // B o r n space i n, blank-separated where a class repeats.
        let classes = dictionary.len() + 1;
        let sequence = [1usize, 2, 3, 4, 6, 5, 4];
        let mut data = vec![0f32; sequence.len() * classes];
        for (step, class) in sequence.into_iter().enumerate() {
            data[step * classes + class] = 1.0;
        }
        assert_eq!(
            ctc_decode(&data, sequence.len(), classes, &dictionary).text,
            "Born in"
        );
        // A dictionary that already carries space is left alone.
        assert_eq!(with_space(dictionary.clone()), dictionary);
    }

    #[test]
    fn confidence_keeps_the_winning_probability() {
        let dictionary: Vec<String> = ["a", "b", " "].iter().map(|s| s.to_string()).collect();
        // "ab" read surely, then a space, then "ba" barely: the second
        // word is flagged, the mean sits between the two.
        let sequence = [(1usize, 0.99f32), (2, 0.98), (3, 0.9), (2, 0.55), (1, 0.58)];
        let mut data = vec![0f32; sequence.len() * 4];
        for (step, (class, probability)) in sequence.into_iter().enumerate() {
            data[step * 4 + class] = probability;
            data[step * 4] = 1.0 - probability;
        }
        let reading = ctc_decode(&data, sequence.len(), 4, &dictionary);
        assert_eq!(reading.text, "ab ba");
        assert_eq!(reading.low_words, vec![("ba".to_owned(), 0.55)]);
        let mean = reading.confidence.expect("letters were read");
        assert!((0.77..0.78).contains(&mean), "{mean}");
        // Nothing read, no confidence invented.
        assert_eq!(ctc_decode(&[1.0, 0.0], 1, 2, &dictionary).confidence, None);
    }

    #[test]
    fn splits_white_lines_on_dark_ground() {
        let mut image = GrayImage::from_pixel(120, 60, Luma([20]));
        for y in [8..16, 34..42] {
            for row in y {
                for x in 10..110 {
                    image.put_pixel(x, row, Luma([240]));
                }
            }
        }
        let lines = text_lines(&DynamicImage::ImageLuma8(image));
        assert_eq!(lines.len(), 2);
        // Inverted for the recognizer: light ground.
        assert!(lines[0].get_pixel(0, 0)[0] > 128);
    }
}
