//! Cleanup for recognizer output: repetition loops (a decoder stuck on one
//! glyph, as manga OCR does on small white credits text) and words glued
//! where the recognizer dropped the space between runs.

/// Common short words a recognizer glues to their neighbour. Only a split
/// where both halves are in this list (or one half is a name-like capitalised
/// word) is applied, so real words stay intact.
const WORDS: &[&str] = &[
    // English
    "a",
    "an",
    "and",
    "as",
    "at",
    "be",
    "been",
    "book",
    "but",
    "by",
    "comic",
    "creator",
    "credits",
    "direction",
    "editor",
    "for",
    "from",
    "has",
    "he",
    "her",
    "his",
    "in",
    "is",
    "issue",
    "it",
    "its",
    "motion",
    "of",
    "on",
    "ongoing",
    "or",
    "picture",
    "publisher",
    "series",
    "she",
    "story",
    "such",
    "that",
    "the",
    "their",
    "they",
    "this",
    "to",
    "trek",
    "was",
    "were",
    "when",
    "who",
    "with",
    "writer",
    "writing",
    // Spanish
    "con",
    "de",
    "del",
    "el",
    "en",
    "es",
    "historia",
    "la",
    "las",
    "los",
    "por",
    "que",
    "su",
    "un",
    "una",
    "y",
    // French
    "au",
    "aux",
    "avec",
    "dans",
    "des",
    "du",
    "est",
    "et",
    "histoire",
    "la",
    "le",
    "les",
    "par",
    "pour",
    "qui",
    "sur",
    "un",
    "une",
];

fn is_word(word: &str) -> bool {
    WORDS.contains(&word.to_lowercase().as_str())
}

/// Collapses a run of the same character repeated more than three times when
/// it dominates its token (the `SSSS…` loop), and drops a token that is one
/// repeated word many times over.
fn collapse_loops(text: &str) -> String {
    text.split_whitespace()
        .filter_map(|token| {
            let chars: Vec<char> = token.chars().collect();
            if chars.len() >= 8 {
                let first = chars[0];
                let same = chars.iter().filter(|c| **c == first).count();
                if same * 4 >= chars.len() * 3 {
                    return None;
                }
            }
            let mut out = String::new();
            let mut run = 0;
            let mut last = None;
            for c in token.chars() {
                run = if Some(c) == last { run + 1 } else { 1 };
                last = Some(c);
                if run <= 3 {
                    out.push(c);
                }
            }
            Some(out)
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Splits one glued token at the boundary that leaves both halves known
/// words, preferring the longest known suffix (`Trekseries` → `Trek series`,
/// `Whenhe's` → `When he's`).
fn split_glued(token: &str) -> String {
    let (core, tail) = match token.strip_suffix("'s") {
        Some(stripped) => (stripped, "'s"),
        None => (token, ""),
    };
    if core.len() < 5 || is_word(core) {
        return token.to_owned();
    }
    let lower = core.to_lowercase();
    let mut best: Option<usize> = None;
    for (index, _) in core.char_indices().skip(2) {
        let (left, right) = (&lower[..index], &lower[index..]);
        // A name-like left half starts capitalised but is not all capitals,
        // and only a longer known suffix splits it off: `StarTrek` in
        // `StarTrekseries` splits, `JOHNSON` and `Andres` stay whole.
        let name_like = core[..index].chars().next().is_some_and(char::is_uppercase)
            && core[..index].chars().any(char::is_lowercase)
            && right.chars().count() >= 4;
        if is_word(right) && (is_word(left) || name_like) {
            // The first boundary leaves the longest known suffix.
            best = Some(index);
            break;
        }
    }
    match best {
        Some(index) => format!("{} {}{}", &core[..index], &core[index..], tail),
        None => token.to_owned(),
    }
}

/// Cleans one block's recognized text.
pub(super) fn clean(text: &str) -> String {
    let text = collapse_loops(text);
    let text = text
        .split_whitespace()
        .map(|token| {
            // `Lanterns#8` → `Lanterns #8`; `)at` → `) at`.
            let token = match token.find('#') {
                Some(index)
                    if index > 0
                        && token[index + 1..].starts_with(|c: char| c.is_ascii_digit()) =>
                {
                    format!("{} {}", &token[..index], &token[index..])
                }
                _ => token.to_owned(),
            };
            let token = match token.find(')') {
                Some(index) if token[index + 1..].starts_with(|c: char| c.is_alphabetic()) => {
                    format!("{} {}", &token[..=index], &token[index + 1..])
                }
                _ => token,
            };
            token
                .split_whitespace()
                .map(split_glued)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join(" ");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::clean;

    #[test]
    fn drops_repetition_loops() {
        assert_eq!(clean(&"S".repeat(80)), "");
        assert_eq!(clean("MARCO LESKO SSSSSSSSSSSSSSSSSS"), "MARCO LESKO");
    }

    #[test]
    fn splits_glued_words() {
        assert_eq!(clean("suchas"), "such as");
        assert_eq!(clean("Whenhe's"), "When he's");
        assert_eq!(clean("StarTrekseries"), "StarTrek series");
        assert_eq!(clean("Lanterns#8"), "Lanterns #8");
        assert_eq!(clean("(direction)at"), "(direction) at");
    }

    #[test]
    fn keeps_real_words() {
        assert_eq!(clean("MIKE JOHNSON"), "MIKE JOHNSON");
        assert_eq!(clean("Andres Guinaldo"), "Andres Guinaldo");
    }
}
