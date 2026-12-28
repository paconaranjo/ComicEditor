//! Forcing a whole text into one case, as comic lettering is either
//! shouted in capitals or set as sentences: the automatic half of the
//! type bar's AA, applied as an OCR reading or a translation lands,
//! with the glossary's own writing put back either way.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{CorrectionField, GlossaryTerm};

/// The two cases a stage can settle every text it writes in; unset,
/// the text lands as the model wrote it.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum TextCase {
    Uppercase,
    Sentence,
}

/// `text` in `mode`, with the glossary's own writing restored: in the
/// source box a term's source keeps its exact capitals, and in the
/// translation box its target does, or a protected term's source, so a
/// name the glossary spells «McRae» never becomes «MCRAE» or «mcrae».
/// Sentence case lowers everything else and raises the first letter of
/// each sentence, past its opening marks.
#[must_use]
pub fn recase(
    text: &str,
    mode: TextCase,
    glossary: &[GlossaryTerm],
    field: CorrectionField,
) -> String {
    let changed = match mode {
        TextCase::Uppercase => text.to_uppercase(),
        TextCase::Sentence => sentence_case(text),
    };
    let mut terms: Vec<&str> = glossary
        .iter()
        .map(|term| match field {
            CorrectionField::Source => term.source.trim(),
            _ if term.protected => term.source.trim(),
            _ => term.target.trim(),
        })
        .filter(|term| !term.is_empty())
        .collect();
    terms.sort_by_key(|term| std::cmp::Reverse(term.chars().count()));
    terms
        .into_iter()
        .fold(changed, |text, term| restore(&text, term))
}

fn sentence_case(text: &str) -> String {
    let mut raise = true;
    let mut out = String::with_capacity(text.len());
    for char in text.to_lowercase().chars() {
        if raise && char.is_alphabetic() {
            out.extend(char.to_uppercase());
            raise = false;
        } else {
            out.push(char);
            if ".!?…".contains(char) {
                raise = true;
            } else if char.is_alphanumeric() {
                raise = false;
            }
        }
    }
    out
}

/// Every whole-word occurrence of `term` in `text`, matched without
/// case, written as the glossary writes it.
fn restore(text: &str, term: &str) -> String {
    let haystack: Vec<char> = text.chars().collect();
    let needle: Vec<char> = term.chars().collect();
    if needle.is_empty() || needle.len() > haystack.len() {
        return text.to_owned();
    }
    let word = |at: Option<char>| at.is_some_and(char::is_alphanumeric);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < haystack.len() {
        let found = at + needle.len() <= haystack.len()
            && haystack[at..at + needle.len()]
                .iter()
                .zip(&needle)
                .all(|(a, b)| a.to_lowercase().eq(b.to_lowercase()))
            && !word(at.checked_sub(1).map(|before| haystack[before]))
            && !word(haystack.get(at + needle.len()).copied());
        if found {
            out.push_str(term);
            at += needle.len();
        } else {
            out.push(haystack[at]);
            at += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn term(source: &str, target: &str, protected: bool) -> GlossaryTerm {
        GlossaryTerm {
            source: source.to_owned(),
            target: target.to_owned(),
            protected,
        }
    }

    #[test]
    fn shouts_and_sentences_whole_past_opening_marks() {
        assert_eq!(
            recase(
                "¡Maldecido demonio! ¿Prueba la espada?",
                TextCase::Uppercase,
                &[],
                CorrectionField::Translation,
            ),
            "¡MALDECIDO DEMONIO! ¿PRUEBA LA ESPADA?"
        );
        assert_eq!(
            recase(
                "¡MALDECIDO DEMONIO! ¿PRUEBA LA ESPADA? SÍ.",
                TextCase::Sentence,
                &[],
                CorrectionField::Translation,
            ),
            "¡Maldecido demonio! ¿Prueba la espada? Sí."
        );
    }

    #[test]
    fn keeps_the_glossarys_own_writing_either_way() {
        let glossary = [term("McRae", "McRae", false), term("TITAN", "", true)];
        assert_eq!(
            recase(
                "McRae y TITAN vienen",
                TextCase::Uppercase,
                &glossary,
                CorrectionField::Translation,
            ),
            "McRae Y TITAN VIENEN"
        );
        assert_eq!(
            recase(
                "MCRAE Y TITAN VIENEN",
                TextCase::Sentence,
                &glossary,
                CorrectionField::Translation,
            ),
            "McRae y TITAN vienen"
        );
        // In the source box the source spelling is the one restored,
        // even where the target is written another way.
        let glossary = [term("McRae", "MACRAE", false)];
        assert_eq!(
            recase(
                "MCRAE VIENE",
                TextCase::Sentence,
                &glossary,
                CorrectionField::Source,
            ),
            "McRae viene"
        );
    }
}
