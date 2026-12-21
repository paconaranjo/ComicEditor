//! A type layer's EngineData: the PDF-like dictionary Photoshop's text engine
//! reads. The keys, their order, and the resource sets follow ag-psd's
//! encoder (`src/text.rs`, `encodeEngineData`); Photoshop fills in what isn't
//! written from its own defaults. craft-psd writes the dictionary in
//! Photoshop's layout.

use craft_psd::engine_data::{Value, write};
use koharu_scene::Align;

/// How the text sits: from its anchor, or wrapped in a box of this size.
pub(crate) enum Shape {
    Point,
    Box(f64, f64),
}

/// A style run: its length in UTF-16 units, its index in the font set, the
/// bold and italic faked for its face, its size, its fill as straight RGBA
/// from 0 to 1, and its tracking.
pub(crate) struct Run {
    pub length: usize,
    pub font: usize,
    pub faux_bold: bool,
    pub faux_italic: bool,
    pub size: f64,
    pub fill: [f32; 4],
    /// The space after each character, in thousandths of an em.
    pub tracking: f64,
}

pub(crate) struct Type<'a> {
    /// Paragraphs ending with `\r`, the last one included.
    pub text: &'a str,
    pub runs: &'a [Run],
    /// PostScript names; Photoshop's first font is always AdobeInvisFont.
    pub fonts: &'a [String],
    pub align: Align,
    /// Photoshop's dictionary for the text's language, when it has one;
    /// see [`photoshop_language`].
    pub language: Option<i64>,
    /// Whether the text runs right to left, which puts the start of its lines
    /// on the right.
    pub rtl: bool,
    pub leading: f64,
    pub vertical: bool,
    pub shape: Shape,
}

use Value::{Array, Bool, Int, Real};

fn dict(entries: Vec<(&str, Value)>) -> Value {
    Value::Dict(
        entries
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect(),
    )
}

fn string(text: &str) -> Value {
    Value::String(text.to_owned())
}

fn floats(values: &[f64]) -> Value {
    Array(values.iter().copied().map(Real).collect())
}

fn color([r, g, b, a]: [f32; 4]) -> Value {
    dict(vec![
        ("Type", Int(1)),
        ("Values", floats(&[a, r, g, b].map(f64::from))),
    ])
}

pub(crate) fn encode(spec: &Type) -> Vec<u8> {
    let (direction, procession) = if spec.vertical { (2, 1) } else { (0, 0) };
    let paragraph_run = || {
        dict(vec![
            (
                "ParagraphSheet",
                dict(vec![
                    ("DefaultStyleSheet", Int(0)),
                    ("Properties", paragraph(spec)),
                ]),
            ),
            (
                "Adjustments",
                dict(vec![
                    ("Axis", floats(&[1.0, 0.0, 1.0])),
                    ("XY", floats(&[0.0, 0.0])),
                ]),
            ),
        ])
    };
    let paragraphs: Vec<i64> = spec.text.split_inclusive('\r').map(utf16).collect();
    let (shape, cookie) = match spec.shape {
        Shape::Point => (0, ("PointBase", floats(&[0.0, 0.0]))),
        Shape::Box(width, height) => (1, ("BoxBounds", floats(&[0.0, 0.0, width, height]))),
    };
    let root = dict(vec![
        (
            "EngineDict",
            dict(vec![
                ("Editor", dict(vec![("Text", string(spec.text))])),
                (
                    "ParagraphRun",
                    dict(vec![
                        ("DefaultRunData", paragraph_run()),
                        (
                            "RunArray",
                            Array(paragraphs.iter().map(|_| paragraph_run()).collect()),
                        ),
                        (
                            "RunLengthArray",
                            Array(paragraphs.into_iter().map(Int).collect()),
                        ),
                        ("IsJoinable", Int(1)),
                    ]),
                ),
                (
                    "StyleRun",
                    dict(vec![
                        (
                            "DefaultRunData",
                            dict(vec![(
                                "StyleSheet",
                                dict(vec![(
                                    "StyleSheetData",
                                    dict(
                                        spec.language
                                            .map(|language| vec![("Language", Int(language))])
                                            .unwrap_or_default(),
                                    ),
                                )]),
                            )]),
                        ),
                        (
                            "RunArray",
                            Array(
                                spec.runs
                                    .iter()
                                    .map(|run| {
                                        dict(vec![(
                                            "StyleSheet",
                                            dict(vec![(
                                                "StyleSheetData",
                                                style(run, spec.language),
                                            )]),
                                        )])
                                    })
                                    .collect(),
                            ),
                        ),
                        (
                            "RunLengthArray",
                            Array(spec.runs.iter().map(|run| Int(run.length as i64)).collect()),
                        ),
                        ("IsJoinable", Int(2)),
                    ]),
                ),
                (
                    "GridInfo",
                    dict(vec![
                        ("GridIsOn", Bool(false)),
                        ("ShowGrid", Bool(false)),
                        ("GridSize", Real(18.0)),
                        ("GridLeading", Real(22.0)),
                        ("GridColor", color([0.0, 0.0, 1.0, 1.0])),
                        ("GridLeadingFillColor", color([0.0, 0.0, 1.0, 1.0])),
                        ("AlignLineHeightToGridFlags", Bool(false)),
                    ]),
                ),
                ("AntiAlias", Int(4)),
                ("UseFractionalGlyphWidths", Bool(true)),
                (
                    "Rendered",
                    dict(vec![
                        ("Version", Int(1)),
                        (
                            "Shapes",
                            dict(vec![
                                ("WritingDirection", Int(direction)),
                                (
                                    "Children",
                                    Array(vec![dict(vec![
                                        ("ShapeType", Int(shape)),
                                        ("Procession", Int(procession)),
                                        (
                                            "Lines",
                                            dict(vec![
                                                ("WritingDirection", Int(direction)),
                                                ("Children", Array(Vec::new())),
                                            ]),
                                        ),
                                        (
                                            "Cookie",
                                            dict(vec![(
                                                "Photoshop",
                                                dict(vec![
                                                    ("ShapeType", Int(shape)),
                                                    cookie,
                                                    (
                                                        "Base",
                                                        dict(vec![
                                                            ("ShapeType", Int(shape)),
                                                            (
                                                                "TransformPoint0",
                                                                floats(&[1.0, 0.0]),
                                                            ),
                                                            (
                                                                "TransformPoint1",
                                                                floats(&[0.0, 1.0]),
                                                            ),
                                                            (
                                                                "TransformPoint2",
                                                                floats(&[0.0, 0.0]),
                                                            ),
                                                        ]),
                                                    ),
                                                ]),
                                            )]),
                                        ),
                                    ])]),
                                ),
                            ]),
                        ),
                    ]),
                ),
            ]),
        ),
        (
            "ResourceDict",
            resources(spec.fonts, spec.language, spec.rtl),
        ),
        (
            "DocumentResources",
            resources(spec.fonts, spec.language, spec.rtl),
        ),
    ]);
    write(&root)
}

fn utf16(text: &str) -> i64 {
    text.encode_utf16().count() as i64
}

fn paragraph(spec: &Type) -> Value {
    // Photoshop's justification: 0 left, 1 right, 2 centre, and 3 and 4
    // justify with the last line left or right.
    let justification = match (spec.align, spec.rtl) {
        (Align::Start, false) | (Align::End, true) => 0,
        (Align::End, false) | (Align::Start, true) => 1,
        (Align::Center, _) => 2,
        (Align::Justify, false) => 3,
        (Align::Justify, true) => 4,
    };
    dict(vec![
        ("Justification", Int(justification)),
        ("FirstLineIndent", Real(0.0)),
        ("StartIndent", Real(0.0)),
        ("EndIndent", Real(0.0)),
        ("SpaceBefore", Real(0.0)),
        ("SpaceAfter", Real(0.0)),
        ("AutoHyphenate", Bool(true)),
        ("HyphenatedWordSize", Int(6)),
        ("PreHyphen", Int(2)),
        ("PostHyphen", Int(2)),
        ("ConsecutiveHyphens", Int(2)),
        ("Zone", Real(36.0)),
        ("WordSpacing", floats(&[0.8, 1.0, 1.33])),
        ("LetterSpacing", floats(&[0.0, 0.0, 0.0])),
        ("GlyphSpacing", floats(&[1.0, 1.0, 1.0])),
        ("AutoLeading", Real(spec.leading)),
        ("LeadingType", Int(0)),
        ("Hanging", Bool(false)),
        ("Burasagari", Bool(false)),
        ("KinsokuOrder", Int(0)),
        ("EveryLineComposer", Bool(false)),
        // Photoshop's paragraph direction and composer engine: 0 is
        // left-to-right in the Latin and East Asian layout, 1 right-to-left
        // in the world-ready one. Without them Photoshop falls back to its
        // international layout, which can move a Spanish ¿ or ¡ to the end
        // of the line; western text must say Latin LTR out loud.
        ("Direction", Int(i64::from(spec.rtl))),
        ("ComposerEngine", Int(i64::from(spec.rtl))),
    ])
}

fn style(run: &Run, language: Option<i64>) -> Value {
    let mut entries = vec![
        ("Font", Int(run.font as i64)),
        ("FontSize", Real(run.size)),
        ("FauxBold", Bool(run.faux_bold)),
        ("FauxItalic", Bool(run.faux_italic)),
        ("AutoLeading", Bool(true)),
        ("AutoKerning", Bool(true)),
        ("Kerning", Int(0)),
        ("Tracking", Int(run.tracking.round() as i64)),
    ];
    // Photoshop reads the run's dictionary from here: without it every
    // layer lands as English (USA), whatever language the text is in, and
    // hyphenation and spell-check follow the wrong dictionary.
    if let Some(language) = language {
        entries.push(("Language", Int(language)));
    }
    entries.push(("FillColor", color(run.fill)));
    dict(entries)
}

/// Photoshop's text-dictionary id for a BCP 47 tag: the `Language` a style
/// run carries, as Krita's PSD reader and Adobe's own language list number
/// them (Spanish is 12, Japanese 30). A variant Photoshop has its own
/// dictionary for wins over its language; a language with no dictionary in
/// that list gets none, so Photoshop keeps its default instead of being
/// handed a wrong one.
pub(crate) fn photoshop_language(tag: &str) -> Option<i64> {
    Some(match tag {
        "en-GB" => 14,
        "fr-CA" => 3,
        "pt-BR" => 11,
        _ => match tag.split('-').next().unwrap_or(tag) {
            "en" => 0,
            "fi" => 1,
            "fr" => 2,
            "de" => 4,
            "gsw" => 6,
            "it" => 7,
            "nb" | "no" => 8,
            "nn" => 9,
            "pt" => 10,
            "es" => 12,
            "sv" => 13,
            "nl" => 15,
            "da" => 16,
            "ca" => 17,
            "ru" => 18,
            "uk" => 19,
            "bg" => 20,
            "sr" => 21,
            "cs" => 22,
            "pl" => 23,
            "ro" => 24,
            "el" => 25,
            "tr" => 26,
            "is" => 27,
            "hu" => 28,
            "zh" | "yue" => 29,
            "ja" => 30,
            _ => return None,
        },
    })
}

fn resources(fonts: &[String], language: Option<i64>, rtl: bool) -> Value {
    let font = |name: &str| {
        dict(vec![
            ("Name", string(name)),
            ("Script", Int(0)),
            ("FontType", Int(0)),
            ("Synthetic", Int(0)),
        ])
    };
    dict(vec![
        (
            "KinsokuSet",
            Array(vec![
                kinsoku("PhotoshopKinsokuHard", HARD_NO_START, HARD_NO_END),
                kinsoku("PhotoshopKinsokuSoft", SOFT_NO_START, SOFT_NO_END),
            ]),
        ),
        (
            "MojiKumiSet",
            Array(
                (1..=4)
                    .map(|set| {
                        dict(vec![(
                            "InternalName",
                            string(&format!("Photoshop6MojiKumiSet{set}")),
                        )])
                    })
                    .collect(),
            ),
        ),
        ("TheNormalStyleSheet", Int(0)),
        ("TheNormalParagraphSheet", Int(0)),
        (
            "ParagraphSheetSet",
            Array(vec![dict(vec![
                ("Name", string("Normal RGB")),
                ("DefaultStyleSheet", Int(0)),
                (
                    "Properties",
                    dict(vec![
                        ("Justification", Int(0)),
                        ("AutoLeading", Real(1.2)),
                        // The normal sheet carries the same direction and
                        // composer as the paragraph runs, as Photoshop
                        // writes them, so a paragraph that falls back to
                        // the sheet keeps the Latin LTR layout too.
                        ("Direction", Int(i64::from(rtl))),
                        ("ComposerEngine", Int(i64::from(rtl))),
                    ]),
                ),
            ])]),
        ),
        (
            "StyleSheetSet",
            Array(vec![dict(vec![
                ("Name", string("Normal RGB")),
                (
                    "StyleSheetData",
                    dict({
                        let mut entries = vec![
                            ("Font", Int(i64::from(fonts.len() > 1))),
                            ("FontSize", Real(12.0)),
                            ("AutoLeading", Bool(true)),
                        ];
                        if let Some(language) = language {
                            entries.push(("Language", Int(language)));
                        }
                        entries.push(("FillColor", color([0.0, 0.0, 0.0, 1.0])));
                        entries
                    }),
                ),
            ])]),
        ),
        (
            "FontSet",
            Array(fonts.iter().map(|name| font(name)).collect()),
        ),
        ("SuperscriptSize", Real(0.583)),
        ("SuperscriptPosition", Real(0.333)),
        ("SubscriptSize", Real(0.583)),
        ("SubscriptPosition", Real(0.333)),
        ("SmallCapSize", Real(0.7)),
    ])
}

/// Photoshop's line-breaking sets for Japanese, as ag-psd writes them.
const HARD_NO_START: &str = "\u{3001}\u{3002}\u{ff0c}\u{ff0e}\u{30fb}\u{ff1a}\u{ff1b}\u{ff1f}\u{ff01}\u{30fc}\u{2015}\u{2019}\u{201d}\u{ff09}\u{3015}\u{ff3d}\u{ff5d}\u{3009}\u{300b}\u{300d}\u{300f}\u{3011}\u{30fd}\u{30fe}\u{309d}\u{309e}\u{3005}\u{3041}\u{3043}\u{3045}\u{3047}\u{3049}\u{3063}\u{3083}\u{3085}\u{3087}\u{308e}\u{30a1}\u{30a3}\u{30a5}\u{30a7}\u{30a9}\u{30c3}\u{30e3}\u{30e5}\u{30e7}\u{30ee}\u{30f5}\u{30f6}\u{309b}\u{309c}?!)]},.:;\u{2103}\u{2109}\u{00a2}\u{ff05}\u{2030}";
const HARD_NO_END: &str = "\u{2018}\u{201c}\u{ff08}\u{3014}\u{ff3b}\u{ff5b}\u{3008}\u{300a}\u{300c}\u{300e}\u{3010}([{\u{ffe5}\u{ff04}\u{00a3}\u{ff20}\u{00a7}\u{3012}\u{ff03}";
const SOFT_NO_START: &str = "\u{3001}\u{3002}\u{ff0c}\u{ff0e}\u{30fb}\u{ff1a}\u{ff1b}\u{ff1f}\u{ff01}\u{2019}\u{201d}\u{ff09}\u{3015}\u{ff3d}\u{ff5d}\u{3009}\u{300b}\u{300d}\u{300f}\u{3011}\u{30fd}\u{30fe}\u{309d}\u{309e}\u{3005}";
const SOFT_NO_END: &str =
    "\u{2018}\u{201c}\u{ff08}\u{3014}\u{ff3b}\u{ff5b}\u{3008}\u{300a}\u{300c}\u{300e}\u{3010}";

fn kinsoku(name: &str, no_start: &str, no_end: &str) -> Value {
    dict(vec![
        ("Name", string(name)),
        ("NoStart", string(no_start)),
        ("NoEnd", string(no_end)),
        ("Keep", string("\u{2015}\u{2025}")),
        ("Hanging", string("\u{3001}\u{3002}.,")),
    ])
}

#[cfg(test)]
mod tests {
    use super::photoshop_language;

    #[test]
    fn photoshop_dictionaries_follow_the_text_language() {
        // The ids Photoshop's Character panel shows: Spanish, not the
        // English (USA) a layer without a Language lands as.
        assert_eq!(photoshop_language("es"), Some(12));
        assert_eq!(photoshop_language("es-MX"), Some(12));
        assert_eq!(photoshop_language("en"), Some(0));
        assert_eq!(photoshop_language("en-GB"), Some(14));
        assert_eq!(photoshop_language("pt-BR"), Some(11));
        assert_eq!(photoshop_language("ja"), Some(30));
        assert_eq!(photoshop_language("zh-Hans"), Some(29));
        // No dictionary in Photoshop's list, and undetermined: none written.
        assert_eq!(photoshop_language("ko"), None);
        assert_eq!(photoshop_language("und"), None);
    }
}
