//! The project's persistent corrections: find-and-replace rules a reviewer
//! settles once — an OCR habit, a name's spelling — and every later OCR and
//! translation applies itself, as the glossary and the memory apply. A rule
//! names the box it corrects, the source, the translation, or both, and can
//! be switched off without losing it.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Which box of a block a correction rule corrects.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum CorrectionField {
    Source,
    Translation,
    #[default]
    Both,
}

/// One persistent correction: `find` always becomes `replace`, in the box
/// `field` names, while `enabled` holds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CorrectionRule {
    pub find: String,
    pub replace: String,
    #[serde(default)]
    pub field: CorrectionField,
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub enabled: bool,
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub whole_word: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub case_sensitive: bool,
}

fn yes() -> bool {
    true
}

fn is_yes(value: &bool) -> bool {
    *value
}

/// `text` with every enabled rule for `field` applied once, in list order.
/// One pass per rule and no return to the top, and a rule never rescans
/// what it just wrote: a replacement holding its own find, or two rules
/// feeding each other, finish instead of looping. A rule finding itself is
/// left alone, as the panel refuses to store one.
#[must_use]
pub fn apply_corrections(text: &str, rules: &[CorrectionRule], field: CorrectionField) -> String {
    let mut corrected = text.to_owned();
    for rule in rules {
        if !rule.enabled || (rule.field != CorrectionField::Both && rule.field != field) {
            continue;
        }
        if rule.find.is_empty() || rule.find.to_lowercase() == rule.replace.trim().to_lowercase() {
            continue;
        }
        corrected = replace_once(&corrected, rule);
    }
    corrected
}

/// `text` with every literal occurrence of the rule's find replaced, whole
/// words only when the rule asks, the replacement cased as the match is: an
/// all-capitals match, as comic lettering shouts, takes an all-capitals
/// replacement, and a capitalized one a capitalized replacement.
fn replace_once(text: &str, rule: &CorrectionRule) -> String {
    let haystack: Vec<char> = text.chars().collect();
    let needle: Vec<char> = rule.find.chars().collect();
    if needle.is_empty() || needle.len() > haystack.len() {
        return text.to_owned();
    }
    let same = |a: char, b: char| {
        a == b || (!rule.case_sensitive && a.to_lowercase().eq(b.to_lowercase()))
    };
    let word = |at: Option<char>| at.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < haystack.len() {
        let found = at + needle.len() <= haystack.len()
            && haystack[at..at + needle.len()]
                .iter()
                .zip(&needle)
                .all(|(a, b)| same(*a, *b))
            && (!rule.whole_word
                || (!word(at.checked_sub(1).map(|before| haystack[before]))
                    && !word(haystack.get(at + needle.len()).copied())));
        if found {
            let matched: String = haystack[at..at + needle.len()].iter().collect();
            out.push_str(&cased(&matched, &rule.replace));
            at += needle.len();
        } else {
            out.push(haystack[at]);
            at += 1;
        }
    }
    out
}

fn cased(matched: &str, replacement: &str) -> String {
    if replacement.is_empty() {
        return replacement.to_owned();
    }
    let letters: Vec<char> = matched.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() > 1 && letters.iter().all(|c| c.is_uppercase()) {
        return replacement.to_uppercase();
    }
    let mut chars = replacement.chars();
    if matched.chars().next().is_some_and(char::is_uppercase)
        && chars.clone().next().is_some_and(char::is_lowercase)
    {
        let first = chars.next().expect("a first character");
        return first.to_uppercase().collect::<String>() + chars.as_str();
    }
    replacement.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(find: &str, replace: &str, field: CorrectionField) -> CorrectionRule {
        CorrectionRule {
            find: find.to_owned(),
            replace: replace.to_owned(),
            field,
            enabled: true,
            whole_word: true,
            case_sensitive: false,
        }
    }

    #[test]
    fn a_rule_corrects_its_box_whole_words_and_casing() {
        let rules = [rule("walace", "Wallace", CorrectionField::Translation)];
        assert_eq!(
            apply_corrections(
                "the WALACE model, walaces apart",
                &rules,
                CorrectionField::Translation
            ),
            "the WALLACE model, walaces apart"
        );
        assert_eq!(
            apply_corrections("the walace model", &rules, CorrectionField::Source),
            "the walace model"
        );
        let rules = [rule("resivido", "recibido", CorrectionField::Both)];
        assert_eq!(
            apply_corrections("Resivido ayer", &rules, CorrectionField::Source),
            "Recibido ayer"
        );
    }

    #[test]
    fn rules_finish_instead_of_looping() {
        // A replacement holding its own find, and a pair feeding each
        // other: each rule runs once, in order, and the text settles.
        let rules = [
            rule("a", "aa", CorrectionField::Both),
            rule("b", "c", CorrectionField::Both),
            rule("c", "b", CorrectionField::Both),
        ];
        assert_eq!(
            apply_corrections("a b", &rules, CorrectionField::Source),
            "aa b"
        );
        let mut off = rule("a", "z", CorrectionField::Both);
        off.enabled = false;
        assert_eq!(apply_corrections("a", &[off], CorrectionField::Source), "a");
    }
}
