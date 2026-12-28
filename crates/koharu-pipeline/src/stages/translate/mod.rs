//! Translation: a turn per page in page order, after a history of the
//! project's earlier pages as they are now, so a fix the user made to a name is
//! what the model reads next, and closing the project loses nothing. A page is
//! its texts as a JSON object numbered in reading order, and its answer must
//! keep the keys, held to a schema; an answer echoing the page before's is
//! asked again without the history it copied. A text given back unchanged, such
//! as a copyright line or a "!?", is in the target's script already, so it
//! keeps its own lettering.

mod conversation;
mod model;
mod placement;
mod turn;

use std::collections::HashMap;

use anyhow::{Context as _, Result, ensure};
use base64::Engine as _;
use icu_experimental::displaynames::{
    DisplayNamesOptions, DisplayNamesPreferences,
    multi::{LanguageDisplayNames, LocaleDisplayNamesFormatter},
};
use icu_locale::LocaleExpander;
use icu_locale_core::{LanguageIdentifier, Locale, langid, subtags::language};
use indoc::formatdoc;
use koharu_llm::rig::{completion::Reasoning, driver::DynModel};
use koharu_scene::{
    Block, CorrectionField, CorrectionRule, GlossaryTerm, LayerId, MemoryEntry, Op, PageId,
    Project, TextCase, apply_corrections, recase,
};
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use serde_json::{Value, json};
use tokio::sync::OwnedMutexGuard;
use tracing::{Instrument as _, info_span};

pub(crate) use self::conversation::{Conversation, Conversations};
use self::{conversation::Exchange, turn::Turn};
use super::{Member, Stopped, Task, action, key, writable};
use crate::{PipelineConfig, Stage};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
#[derive(specta::Type)]
pub struct TranslatorConfig {
    /// A `vendor/model` reference, as koharu-llm connects one.
    pub model: String,
    /// A language CLDR names in English.
    #[serde(deserialize_with = "target")]
    #[specta(type = String)]
    pub target: LanguageIdentifier,
    /// The user's own instructions to the model, in any language and form,
    /// such as a name's spelling or the tone; they follow Koharu's own system
    /// prompt as written, and can't replace it.
    pub instructions: String,
    /// Whether each page's turn shows the model the page itself beside its
    /// texts, as an image goes with a chat message to OpenAI's and Gemini's
    /// models; a model that reads no images goes without it.
    pub vision: bool,
    /// How much the model reasons before it answers: off, or one of rig's
    /// portable levels after OpenAI's `reasoning_effort`, written as one word;
    /// the model's own default when unset. rig refuses off for a model that
    /// can't stop reasoning.
    #[serde(with = "koharu_llm::reasoning")]
    #[specta(type = Option<String>)]
    pub reasoning: Option<Reasoning>,
    /// The model Contrastar translates one block with, chosen in
    /// settings; the main one when unset. Its translation is only
    /// shown: nothing is written until the reviewer uses it.
    pub contrast: Option<String>,
    /// The case every translation is settled in as it lands, chosen in
    /// settings; as translated when unset. The glossary's own writing
    /// is restored either way.
    pub case: Option<TextCase>,
}

impl Default for TranslatorConfig {
    fn default() -> Self {
        Self {
            // On 16 Blue Archive pages 9B read names and meaning that 2B
            // missed, such as Shale for シャーレ where 2B wrote "tray", at
            // about twice the decoding time.
            model: "koharu/index-translate-9b".to_owned(),
            target: langid!("es"),
            instructions: String::new(),
            vision: false,
            reasoning: None,
            contrast: None,
            case: None,
        }
    }
}

/// The system prompt: Index-Translate's structured-data template in English,
/// as bilibili/Index-Translate's `docs/prompts.md` gives it
/// (93ac63774d1c6939aec05e6f0f191bf90f225365, Apache-2.0), for the JSON the
/// answer is parsed by; then the user's instructions as they wrote them,
/// whatever their form.
fn system(
    config: &TranslatorConfig,
    glossary: &[GlossaryTerm],
    memory: &Memory,
    texts: &[String],
) -> Result<String> {
    let template = formatdoc! {"
        Translate the manga text in each message into {target}. Each message is a page's texts as a JSON object, numbered in reading order: translate only the values, and never alter the structure or the keys. Output only the translated JSON, without any explanation.",
        target = name(&config.target)?,
    };
    let mut prompt = template;
    if let Some(glossary) = glossary_prompt(glossary, texts) {
        prompt = format!("{prompt}\n\n{glossary}");
    }
    if let Some(memory) = memory.prompt(texts) {
        prompt = format!("{prompt}\n\n{memory}");
    }
    Ok(match config.instructions.trim() {
        "" => prompt,
        instructions => formatdoc! {"
            {prompt}

            {instructions}",
            prompt = prompt,
            instructions = instructions,
        },
    })
}

/// The series glossary as prompt lines, only the terms this page's texts
/// hold, so a long glossary costs nothing on pages without its terms. A
/// protected term stays exactly as written; another is always translated
/// as its target.
fn glossary_prompt(glossary: &[GlossaryTerm], texts: &[String]) -> Option<String> {
    let lines: Vec<String> = relevant(glossary, texts)
        .map(|term| {
            if term.protected {
                format!(
                    "- Keep {:?} exactly as written; do not translate it.",
                    term.source.trim()
                )
            } else {
                format!(
                    "- Translate {:?} as {:?}.",
                    term.source.trim(),
                    term.target.trim()
                )
            }
        })
        .collect();
    (!lines.is_empty()).then(|| {
        format!(
            "Glossary for this series. Apply it exactly:\n{}",
            lines.join("\n")
        )
    })
}

/// The glossary terms `texts` hold, matched without case; a term with no
/// source, or no target and not protected, says nothing and is left out.
fn relevant<'a>(
    glossary: &'a [GlossaryTerm],
    texts: &'a [String],
) -> impl Iterator<Item = &'a GlossaryTerm> {
    glossary.iter().filter(move |term| {
        let source = term.source.trim();
        !source.is_empty()
            && (term.protected || !term.target.trim().is_empty())
            && texts
                .iter()
                .any(|text| text.to_lowercase().contains(&source.to_lowercase()))
    })
}

/// What a block holding exactly a glossary term translates to, without
/// asking the model: its target, or itself when protected, which the
/// unchanged path then leaves as the original lettering.
fn exact(glossary: &[GlossaryTerm], text: &str) -> Option<String> {
    let text = text.trim();
    glossary.iter().find_map(|term| {
        let source = term.source.trim();
        (source.eq_ignore_ascii_case(text) && (term.protected || !term.target.trim().is_empty()))
            .then(|| {
                if term.protected {
                    text.to_owned()
                } else {
                    term.target.trim().to_owned()
                }
            })
    })
}

/// A text as the memory compares it: case folded, whitespace collapsed,
/// and the punctuation a balloon's lettering varies dropped — except
/// ¿?¡!, which are kept exactly, so "Wait!", "Wait?" and "Wait" are
/// different lines and a question never reuses an exclamation's entry.
fn normalized(text: &str) -> String {
    text.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches(|c: char| !c.is_alphanumeric() && !matches!(c, '¿' | '?' | '¡' | '!'))
        .to_owned()
}

/// The translation memory a page translates with, indexed once: each
/// entry's normalized source and its words are worked out when the
/// memory is built and reused for every text asked of it, instead of
/// normalized again per text. On a measured synthetic volume of 200
/// pages of 20 blocks, a page's exact lookups and prompt hints took
/// about 1.9 s of repeated normalization against about 0.09 s indexed.
#[derive(Default)]
struct Memory {
    entries: Vec<MemoryEntry>,
    /// Normalized source to its newest entry's target.
    exact: HashMap<String, String>,
    /// Each entry's words, beside `entries`; none where its target is
    /// blank, as such an entry hints at nothing.
    words: Vec<Vec<String>>,
}

impl Memory {
    fn new(entries: Vec<MemoryEntry>) -> Self {
        let mut exact = HashMap::new();
        let mut words = Vec::with_capacity(entries.len());
        for entry in &entries {
            let held = if entry.target.trim().is_empty() {
                Vec::new()
            } else {
                let wanted = normalized(&entry.source);
                if !wanted.is_empty() {
                    // The newest entry wins, as a scan from the end did.
                    exact.insert(wanted, entry.target.trim().to_owned());
                }
                words_of(&entry.source)
            };
            words.push(held);
        }
        Self {
            entries,
            exact,
            words,
        }
    }

    /// What the memory holds for `text`, matched exactly once
    /// normalized, so a repeated line needs no model.
    fn exact(&self, text: &str) -> Option<String> {
        let wanted = normalized(text);
        (!wanted.is_empty())
            .then(|| self.exact.get(&wanted).cloned())
            .flatten()
    }

    /// The memory entries near this page's texts, as prompt lines: an
    /// entry sharing at least half its words with a text, best first, a
    /// few at most, so the model keeps the series' phrasing without
    /// the whole memory riding along.
    fn prompt(&self, texts: &[String]) -> Option<String> {
        let asked: Vec<Vec<String>> = texts.iter().map(|text| words_of(text)).collect();
        let mut scored: Vec<(usize, &MemoryEntry)> = self
            .entries
            .iter()
            .zip(&self.words)
            .filter_map(|(entry, held)| {
                if held.is_empty() {
                    return None;
                }
                let shared = asked
                    .iter()
                    .map(|asked| held.iter().filter(|word| asked.contains(word)).count())
                    .max()
                    .unwrap_or(0);
                (shared * 2 >= held.len() && shared > 0).then_some((shared, entry))
            })
            .collect();
        scored.sort_by_key(|(shared, _)| std::cmp::Reverse(*shared));
        let lines: Vec<String> = scored
            .into_iter()
            .take(8)
            .map(|(_, entry)| {
                format!(
                    "- {:?} was translated as {:?}.",
                    entry.source.trim(),
                    entry.target.trim()
                )
            })
            .collect();
        (!lines.is_empty()).then(|| {
            format!(
                "Earlier in this series, keep the same phrasing:\n{}",
                lines.join("\n")
            )
        })
    }
}

/// A text's words as the memory compares them: normalized, split on
/// what isn't a letter or digit, the short ones dropped.
fn words_of(text: &str) -> Vec<String> {
    normalized(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() > 2)
        .map(str::to_owned)
        .collect()
}

/// `memory` with `learned` recorded: one entry per normalized source and
/// target language, the
/// newest last, capped so a long series keeps its recent phrasing.
fn recorded(memory: &[MemoryEntry], learned: Vec<MemoryEntry>) -> Vec<MemoryEntry> {
    const CAP: usize = 2000;
    let mut kept: Vec<MemoryEntry> = Vec::new();
    for entry in memory.iter().cloned().chain(learned) {
        if entry.source.trim().is_empty() || entry.target.trim().is_empty() {
            continue;
        }
        kept.retain(|held| {
            normalized(&held.source) != normalized(&entry.source) || held.language != entry.language
        });
        kept.push(entry);
    }
    kept.split_off(kept.len().saturating_sub(CAP))
}

/// Spanish opens its exclamations and questions, so a model answer that
/// only closes them gets the matching `¡` or `¿` where the sentence
/// starts, inside any quote, parenthesis, or dialogue dash opening it.
/// A sentence already opened, or closing mixed `!?`, stays as written,
/// and a leading ASCII mark is turned into the opening one.
fn spanish_marks(target: &LanguageIdentifier, text: &str) -> String {
    if target.language != language!("es") {
        return text.to_owned();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut marked = String::with_capacity(text.len());
    let mut start = 0;
    while start < chars.len() {
        let end = sentence_end(&chars, start);
        mark_sentence(&chars[start..end], &mut marked);
        start = end;
    }
    marked
}

/// Where the sentence starting at `start` ends: after its closing marks
/// and any quote or parenthesis closing around them, or at a line break.
fn sentence_end(chars: &[char], start: usize) -> usize {
    let mut index = start;
    while index < chars.len() {
        match chars[index] {
            '\n' => return index + 1,
            '.' if abbreviation(chars, index) => {}
            // A mark opening the sentence, as in `!Hola!`, ends nothing;
            // the closing mark after its words does.
            '!' | '?' if leading_mark(chars, start, index) => {
                while index < chars.len() && matches!(chars[index], '!' | '?') {
                    index += 1;
                }
                continue;
            }
            '.' | '!' | '?' | '…' => {
                let mut end = index;
                while end < chars.len() && matches!(chars[end], '.' | '!' | '?' | '…') {
                    end += 1;
                }
                while end < chars.len()
                    && matches!(chars[end], '»' | '"' | '”' | '’' | '\'' | ')' | ']' | '}')
                {
                    end += 1;
                }
                return end;
            }
            _ => {}
        }
        index += 1;
    }
    chars.len()
}

/// A `!` or `?` cluster opening a sentence rather than closing one:
/// nothing of the sentence's own words precedes it, or a quote,
/// parenthesis, or dash opening quoted speech does, and its words follow.
fn leading_mark(chars: &[char], start: usize, index: usize) -> bool {
    let mut end = index;
    while end < chars.len() && matches!(chars[end], '!' | '?') {
        end += 1;
    }
    if !chars[end..]
        .iter()
        .take_while(|&&ch| ch != '\n')
        .any(|ch| ch.is_alphanumeric())
    {
        return false;
    }
    if !chars[start..index].iter().any(|ch| ch.is_alphanumeric()) {
        return true;
    }
    chars[start..index]
        .iter()
        .rev()
        .find(|ch| !ch.is_whitespace())
        .is_some_and(|&ch| matches!(ch, '«' | '“' | '"' | '(' | '[' | '{' | '—' | '–'))
}

/// A period that ends no sentence: one joining a word or a decimal, an
/// initial's, or an honorific's, as in `Sr. López`.
fn abbreviation(chars: &[char], period: usize) -> bool {
    if chars
        .get(period + 1)
        .is_some_and(|next| next.is_alphanumeric())
    {
        return true;
    }
    let mut begin = period;
    while begin > 0 && chars[begin - 1].is_alphabetic() {
        begin -= 1;
    }
    let word: String = chars[begin..period]
        .iter()
        .collect::<String>()
        .to_lowercase();
    word.chars().count() == 1
        || matches!(
            word.as_str(),
            "sr" | "sra" | "srta" | "dr" | "dra" | "ud" | "uds"
        )
}

/// One sentence of a Spanish answer, with its opening mark in `marked`.
fn mark_sentence(sentence: &[char], marked: &mut String) {
    // The closing cluster: terminal marks before any closing quote or
    // parenthesis and trailing space.
    let mut cluster_end = sentence.len();
    while cluster_end > 0
        && (sentence[cluster_end - 1].is_whitespace()
            || matches!(
                sentence[cluster_end - 1],
                '»' | '"' | '”' | '’' | '\'' | ')' | ']' | '}'
            ))
    {
        cluster_end -= 1;
    }
    let mut cluster_start = cluster_end;
    while cluster_start > 0 && matches!(sentence[cluster_start - 1], '.' | '!' | '?' | '…') {
        cluster_start -= 1;
    }
    let cluster = &sentence[cluster_start..cluster_end];
    let opening = match (cluster.contains(&'!'), cluster.contains(&'?')) {
        (true, false) => '¡',
        (false, true) => '¿',
        _ => {
            marked.extend(sentence.iter());
            return;
        }
    };
    if !sentence.iter().any(|ch| ch.is_alphanumeric())
        || sentence.iter().any(|&ch| matches!(ch, '¡' | '¿'))
    {
        marked.extend(sentence.iter());
        return;
    }
    let closing = if opening == '¡' { '!' } else { '?' };
    // Where the sentence's own words start, past a quote, parenthesis,
    // or dialogue dash opening it.
    let first = sentence
        .iter()
        .position(|&ch| {
            !ch.is_whitespace()
                && !matches!(
                    ch,
                    '«' | '“' | '‘' | '"' | '\'' | '(' | '[' | '{' | '—' | '–' | '-'
                )
        })
        .unwrap_or(sentence.len());
    // Quoted speech opens inside its quote, narration before it aside:
    // a quote still open at the closing mark holds the exclamation.
    let quoted = (0..cluster_start).find(|&index| {
        let closer = match sentence[index] {
            '«' => '»',
            '“' => '”',
            '"' => '"',
            _ => return false,
        };
        !sentence[index + 1..cluster_start].contains(&closer)
            && sentence[index + 1..cluster_start]
                .iter()
                .any(|ch| ch.is_alphanumeric())
    });
    let mut at = quoted.map_or(first, |index| index + 1);
    while at < cluster_start && sentence[at].is_whitespace() {
        at += 1;
    }
    // An ASCII mark already opening the sentence becomes the opening
    // one; a mismatched one is left as written.
    let leading = sentence.get(at).copied();
    if matches!(leading, Some('!' | '?')) && leading != Some(closing) {
        marked.extend(sentence.iter());
        return;
    }
    marked.extend(sentence[..at].iter());
    marked.push(opening);
    marked.extend(sentence[at + usize::from(leading == Some(closing))..].iter());
}

fn target<'de, D: Deserializer<'de>>(deserializer: D) -> Result<LanguageIdentifier, D::Error> {
    let target = LanguageIdentifier::deserialize(deserializer)?;
    name(&target).map_err(D::Error::custom)?;
    Ok(target)
}

/// A page's texts, the page as a JPEG in base 64 when the model sees it, and
/// the pages before it.
struct Page {
    /// Each block, its source's language, and the translation it held
    /// when the page was read, so an edit made while the model works
    /// isn't overwritten when the answer lands.
    blocks: Vec<(LayerId, LanguageIdentifier, Option<String>)>,
    texts: Vec<String>,
    image: Option<String>,
    history: Vec<Exchange>,
    glossary: Vec<GlossaryTerm>,
    memory: Memory,
    corrections: Vec<CorrectionRule>,
}

/// A translation as it lands: the project's corrections, then the
/// case settings name, with the glossary's own writing restored.
fn settled(text: &str, page: &Page, case: Option<TextCase>) -> String {
    let text = apply_corrections(text, &page.corrections, CorrectionField::Translation);
    match case {
        Some(case) => recase(&text, case, &page.glossary, CorrectionField::Translation),
        None => text,
    }
}

pub(crate) async fn translate(
    task: &Task,
    config: &PipelineConfig,
    mut conversation: OwnedMutexGuard<Conversation>,
) -> Result<()> {
    let member = &task.members[0];
    let translator = config.translator.clone();
    let (read, vision, target) = (member.clone(), translator.vision, translator.target.clone());
    let page = tokio::task::spawn_blocking(move || {
        let _span = info_span!("read", stage = %Stage::Translate, page = read.index + 1).entered();
        page(&read, vision, &target)
    })
    .await??;
    let Some(page) = page else {
        return Ok(());
    };
    // A text the glossary or the memory already settles is not asked of
    // the model at all; a page of nothing but repeats loads no model.
    let known: Vec<Option<String>> = page
        .texts
        .iter()
        .map(|text| exact(&page.glossary, text).or_else(|| page.memory.exact(text)))
        .collect();
    let asked: Vec<String> = page
        .texts
        .iter()
        .zip(&known)
        .filter(|(_, known)| known.is_none())
        .map(|(text, _)| text.clone())
        .collect();
    let conversation = &mut *conversation;
    let translations: Vec<String> = if asked.is_empty() {
        known.into_iter().map(Option::unwrap_or_default).collect()
    } else {
        let model = match key(Stage::Translate, config) {
            // A local model loads on the GPU thread, which only hands it over:
            // its engine runs on a thread of its own, so the turn waits off the
            // GPU thread, and the other stages go on.
            Some(key) => {
                let (reference, images) = (translator.model.clone(), translator.vision);
                task.inference(&[member], move |models| {
                    let model = models.get(&key, |_| model::load(&reference, images))?;
                    Ok(DynModel::clone(model))
                })
                .await?
            }
            None => {
                task.started(&[member]);
                conversation.hosted(&translator).await?
            }
        };
        let system = system(&translator, &page.glossary, &page.memory, &asked)?;
        let turn = Turn::new(
            system,
            target_lang(&translator.target),
            &asked,
            page.image.as_deref(),
            translator.reasoning,
        );
        let answer = turn
            .take(conversation, &page.history, &model)
            .instrument(info_span!("llm", texts = asked.len()));
        let answer = tokio::select! {
            answer = answer => answer?,
            () = member.cancel.cancelled() => return Err(Stopped.into()),
        };
        let mut answer = answer.into_iter();
        // Spanish opening marks settle a model answer as it lands; a text
        // the glossary or the memory settled keeps its own writing.
        known
            .into_iter()
            .map(|known| {
                known.unwrap_or_else(|| {
                    spanish_marks(&translator.target, &answer.next().unwrap_or_default())
                })
            })
            .collect()
    };
    // The project's persistent corrections settle each translation as it
    // lands, the memory's and the glossary's included, before it is placed
    // or remembered, and the case settings name settles it after them.
    let translations: Vec<String> = translations
        .iter()
        .map(|text| settled(text, &page, translator.case))
        .collect();
    let translated = page
        .blocks
        .into_iter()
        .zip(page.texts)
        .zip(translations)
        .map(|(((block, source, before), original), text)| Translated {
            block,
            source,
            original,
            before,
            text,
            placed: None,
        })
        .collect();
    // Placing measures the texts, which waits for a font that isn't in yet,
    // so it's done before the project is held to write them.
    let (read, target) = (member.clone(), translator.target.clone());
    let translated = tokio::task::spawn_blocking(move || {
        let _span = info_span!("place", stage = %Stage::Translate, page = read.index + 1).entered();
        let project = read.session.lock().project();
        placed(&project, read.page, translated, &target)
    })
    .await??;
    member
        .apply(Stage::Translate, move |session| {
            Ok(written(&session.project(), translated, &translator))
        })
        .await
}

/// One block translated with the contrast model, returned and never
/// written: the reviewer compares it with the translation as it stands
/// and uses it only by their own click. The page's history and glossary
/// go with it, as in a run, so the comparison is fair.
pub(crate) async fn contrast(
    task: &Task,
    config: &PipelineConfig,
    conversation: &mut Conversation,
) -> Result<String> {
    let member = &task.members[0];
    let mut translator = config.translator.clone();
    if let Some(model) = translator
        .contrast
        .take()
        .filter(|model| !model.trim().is_empty())
    {
        translator.model = model;
    }
    let mut contrast_config = config.clone();
    contrast_config.translator = translator.clone();
    let (read, vision, target) = (member.clone(), translator.vision, translator.target.clone());
    let page = tokio::task::spawn_blocking(move || page(&read, vision, &target)).await??;
    let Some(page) = page else {
        anyhow::bail!("the block has no source text");
    };
    if let Some(known) = page
        .texts
        .first()
        .and_then(|text| exact(&page.glossary, text).or_else(|| page.memory.exact(text)))
    {
        return Ok(settled(&known, &page, translator.case));
    }
    let model = match key(Stage::Translate, &contrast_config) {
        Some(key) => {
            let (reference, images) = (translator.model.clone(), translator.vision);
            task.inference(&[member], move |models| {
                let model = models.get(&key, |_| model::load(&reference, images))?;
                Ok(DynModel::clone(model))
            })
            .await?
        }
        None => conversation.hosted(&translator).await?,
    };
    let system = system(&translator, &page.glossary, &page.memory, &page.texts)?;
    let turn = Turn::new(
        system,
        target_lang(&translator.target),
        &page.texts,
        page.image.as_deref(),
        translator.reasoning,
    );
    let answer = turn.take(conversation, &page.history, &model).await?;
    let text = answer.into_iter().next().unwrap_or_default();
    Ok(settled(
        &spanish_marks(&translator.target, &text),
        &page,
        translator.case,
    ))
}

/// The page's texts the task works on, the page itself when the model sees
/// it, and the pages before it translated into `target`; `None` when it has
/// no text.
fn page(member: &Member, vision: bool, target: &LanguageIdentifier) -> Result<Option<Page>> {
    // A page with no scan, such as a blank one with typed text, goes
    // without its image.
    let seen = if vision { member.scan()? } else { None };
    let (project, image) = match seen {
        Some((project, scan)) => (project, Some(sight(&scan)?)),
        None => (member.session.lock().project(), None),
    };
    let (blocks, texts): (Vec<_>, Vec<_>) = member
        .blocks(&project)
        .into_iter()
        .map(|(id, block)| {
            let text = block.source.content.text();
            let before = block
                .translation
                .as_ref()
                .map(|translation| translation.content.text());
            ((id, block.source.language.clone(), before), text)
        })
        .filter(|(_, text)| !text.trim().is_empty())
        .unzip();
    if texts.is_empty() {
        return Ok(None);
    }
    // The history and the memory in one pass over the project: every
    // translation it already holds joins the memory, so work done
    // before the memory existed — or fixed by hand since — is reused
    // too, and the pages before this one make the history. Reading
    // them apart walked every block twice per page translated.
    let mut entries: Vec<MemoryEntry> = Vec::new();
    let mut history = Vec::new();
    let mut before = true;
    for held in project.pages() {
        if held.id == member.page {
            before = false;
        }
        let Ok(blocks) = project.blocks(held.id) else {
            continue;
        };
        let (mut said, mut answered) = (Vec::new(), Vec::new());
        for (_, block) in blocks {
            let Some(translation) = &block.translation else {
                continue;
            };
            // One typed where the model gave none is undetermined, and
            // the user's own.
            if translation.language != *target
                && translation.language != LanguageIdentifier::UNKNOWN
            {
                continue;
            }
            let (source, translated) = (block.source.content.text(), translation.content.text());
            if before && !source.trim().is_empty() && !translated.trim().is_empty() {
                said.push(source.clone());
                answered.push(translated.clone());
            }
            if !source.trim().is_empty()
                && !translated.trim().is_empty()
                && normalized(&source) != normalized(&translated)
            {
                entries.push(MemoryEntry {
                    source,
                    target: translated,
                    language: Some(target.clone()),
                });
            }
        }
        if let Some(exchange) = conversation::exchange(held.id, said, answered) {
            history.push(exchange);
        }
    }
    // Stored entries for another target language are not this page's
    // memory; entries saved before the language was recorded have none
    // and keep being reused, as they were when written. A stored entry
    // is the later word and wins over the project's own.
    entries.extend(
        project
            .meta()
            .memory
            .iter()
            .filter(|entry| match &entry.language {
                None => true,
                Some(language) => *language == *target || *language == LanguageIdentifier::UNKNOWN,
            })
            .cloned(),
    );
    Ok(Some(Page {
        blocks,
        texts,
        image,
        history,
        glossary: project.meta().glossary.clone(),
        memory: Memory::new(entries),
        corrections: project.meta().corrections.clone(),
    }))
}

/// The longest side of the page a model sees, in pixels: about 1,120 image
/// tokens to Index-Translate, above the 1,024 llama.cpp asks of Qwen-VL
/// models, where the whole scan took 4,050 and read no better.
const SIGHT: u32 = 1280;

/// `scan` at `SIGHT` as a JPEG in base 64. Each pixel averages the scan's
/// under it: a fraction of Lanczos's time, and the page is on the
/// translation's critical path.
fn sight(scan: &image::DynamicImage) -> Result<String> {
    let page = scan.thumbnail(SIGHT, SIGHT).to_rgb8();
    let mut bytes = Vec::new();
    page.write_to(
        &mut std::io::Cursor::new(&mut bytes),
        image::ImageFormat::Jpeg,
    )?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// A block's new translation.
struct Translated {
    block: LayerId,
    /// Its source's language.
    source: LanguageIdentifier,
    /// Its source text, as the memory records it beside the translation.
    original: String,
    /// The translation it held when the page was read.
    before: Option<String>,
    text: String,
    /// The patch placing it, unless it isn't written.
    placed: Option<Value>,
}

/// Whether `text` is `block`'s source given back: its clean-up would erase
/// the lettering for the translation to redraw it in another hand.
fn unchanged(block: &Block, text: &str) -> bool {
    text.trim() == block.source.content.text().trim()
}

/// Whether `block` changed since the page was read: its source or its
/// translation edited while the model worked, so writing the answer
/// would lose the user's edit.
fn edited(block: &Block, each: &Translated) -> bool {
    block.source.content.text() != each.original
        || block
            .translation
            .as_ref()
            .map(|translation| translation.content.text())
            != each.before
}

/// `translated` placed on `page`, as it is now.
fn placed(
    project: &Project,
    page: PageId,
    mut translated: Vec<Translated>,
    target: &LanguageIdentifier,
) -> Result<Vec<Translated>> {
    let texts: Vec<(LayerId, String)> = translated
        .iter()
        .filter(|each| {
            writable(project, each.block)
                .is_some_and(|block| !unchanged(block, &each.text) && !edited(block, each))
        })
        .map(|each| (each.block, each.text.clone()))
        .collect();
    if texts.is_empty() {
        return Ok(translated);
    }
    let mut patches: HashMap<LayerId, Value> = placement::place(project, page, &texts, target)?
        .into_iter()
        .collect();
    for each in &mut translated {
        each.placed = patches.remove(&each.block);
    }
    Ok(translated)
}

/// The ops writing each block's translation, as it's placed, into the project
/// as it is now.
fn written(project: &Project, translated: Vec<Translated>, config: &TranslatorConfig) -> Vec<Op> {
    let target = &config.target;
    let mut ops = Vec::new();
    let mut learned: Vec<MemoryEntry> = Vec::new();
    for each in translated {
        let block = each.block;
        let Some(found) = writable(project, block) else {
            continue;
        };
        if edited(found, &each) {
            tracing::warn!(
                "un bloque se editó mientras se traducía; se conserva tu edición y no se aplica la traducción de ese bloque"
            );
            continue;
        }
        let Some(placed) = each.placed else {
            if unchanged(found, &each.text) {
                ops.push(Op::UpdateLayer {
                    layer: block.into(),
                    patch: json!({"translation": null, "cleanup": {"visible": false}}),
                });
            }
            continue;
        };
        learned.push(MemoryEntry {
            source: each.original.clone(),
            target: each.text.clone(),
            language: Some(target.clone()),
        });
        ops.push(Op::SetText {
            layer: block.into(),
            text: each.text,
        });
        ops.push(Op::UpdateLayer {
            layer: block.into(),
            patch: placed,
        });
        ops.push(Op::UpdateLayer {
            layer: block.into(),
            patch: json!({"translation": {"language": target}, "cleanup": {"visible": true}}),
        });
        let parameters = json!({"sourceLanguage": each.source, "targetLanguage": target});
        ops.push(Op::SetAttribute {
            layer: block.into(),
            namespace: "c2pa".to_owned(),
            key: "translation".to_owned(),
            value: Some(action("c2pa.translated", &config.model, Some(parameters))),
        });
    }
    // What this page settled joins the series memory, in the same edit,
    // so undoing the translation undoes what it taught.
    if !learned.is_empty() {
        let memory = recorded(&project.meta().memory, learned);
        ops.push(Op::UpdateMeta {
            patch: json!({"memory": memory}),
        });
    }
    ops
}

/// The target as it's named: Chinese by its script, which its region implies,
/// and another language without a region its language implies, as ja-JP is
/// Japanese.
fn named(target: &LanguageIdentifier) -> LanguageIdentifier {
    let mut target = target.clone();
    let expander = LocaleExpander::new_extended();
    if target.language == language!("zh") {
        expander.maximize(&mut target);
        target.region = None;
    } else {
        expander.minimize(&mut target);
    }
    target
}

/// The target as PLaMo 3 Translate's chat template reads `target_lang`: the
/// language and the script it's [`named`] by, in lower case, such as `zh-hans`.
fn target_lang(target: &LanguageIdentifier) -> String {
    let mut target = named(target);
    target.region = None;
    target.to_string().to_ascii_lowercase()
}

/// The target's plain English name from CLDR, such as Simplified Chinese, as
/// it's [`named`]. A language CLDR doesn't name fails, rather than going in as
/// its tag.
fn name(target: &LanguageIdentifier) -> Result<String> {
    let target = named(target);
    let english = DisplayNamesPreferences::from(&langid!("en"));
    let options = DisplayNamesOptions::default();
    let languages = LanguageDisplayNames::try_new(english, options)
        .context("couldn't load CLDR's language names")?;
    ensure!(
        languages.of(target.language).is_some(),
        "CLDR has no English name for {target}"
    );
    let locales = LocaleDisplayNamesFormatter::try_new(english, options)
        .context("couldn't load CLDR's locale names")?;
    Ok(locales.of(&Locale::from(target)).into_owned())
}

#[cfg(test)]
mod tests {
    use indoc::indoc;
    use koharu_scene::{Edit, Session};

    use super::*;

    #[test]
    fn a_balloon_locked_while_translating_leaves_the_others_their_translation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        let block = |x: f64| {
            json!({"kind": "block", "source": {
                "content": "猫", "language": "ja",
                "frame": {"box": {"bounds": {"x": x, "y": 20.0, "width": 40.0, "height": 120.0}}},
            }})
        };
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!([
                {"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}},
                {"op": "add_layer", "id": "$balloon", "page": "$p", "index": 0,
                    "layer": {"kind": "balloon", "outline": "M0 0 L200 0 L200 160 L0 160 Z"}},
                {"op": "add_layer", "page": "$p", "parent": "$balloon", "index": 0,
                    "layer": block(20.0)},
                {"op": "add_layer", "page": "$p", "index": 1, "layer": block(220.0)},
                // The lock comes on after the translator read the page.
                {"op": "update_layer", "layer": "$balloon", "patch": {"locked": true}},
            ]))?,
        })?;
        let project = session.project();
        let page = project.pages().next().context("a page")?.id;
        let translated = project
            .blocks(page)?
            .into_iter()
            .map(|(block, _)| Translated {
                block,
                source: langid!("ja"),
                original: "猫".to_owned(),
                before: None,
                text: "Cat".to_owned(),
                placed: Some(json!({})),
            })
            .collect();
        let ops = written(&project, translated, &TranslatorConfig::default());
        session.apply(Edit {
            label: "translate".to_owned(),
            ops,
        })?;
        let translations: Vec<Option<String>> = session
            .project()
            .blocks(page)?
            .into_iter()
            .map(|(_, block)| block.translation.as_ref().map(|text| text.content.text()))
            .collect();
        assert_eq!(translations, [None, Some("Cat".to_owned())]);
        Ok(())
    }

    #[test]
    fn a_block_edited_while_translating_keeps_the_users_edit() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut session =
            Session::create(dir.path().join("test.khr"), koharu_scene::Meta::default())?;
        let block = |x: f64| {
            json!({"kind": "block", "source": {
                "content": "猫", "language": "ja",
                "frame": {"box": {"bounds": {"x": x, "y": 20.0, "width": 40.0, "height": 120.0}}},
            }})
        };
        session.apply(Edit {
            label: "test".to_owned(),
            ops: serde_json::from_value(json!([
                {"op": "add_page", "id": "$p", "index": 0, "size": {"width": 400, "height": 400}},
                {"op": "add_layer", "page": "$p", "index": 0, "layer": block(20.0)},
                {"op": "add_layer", "page": "$p", "index": 1, "layer": block(220.0)},
            ]))?,
        })?;
        let project = session.project();
        let page = project.pages().next().context("a page")?.id;
        // The first block held a translation when the page was read and
        // holds none now: it was edited while the model worked.
        let translated = project
            .blocks(page)?
            .into_iter()
            .enumerate()
            .map(|(at, (block, _))| Translated {
                block,
                source: langid!("ja"),
                original: "猫".to_owned(),
                before: (at == 0).then(|| "Gato".to_owned()),
                text: "Cat".to_owned(),
                placed: Some(json!({})),
            })
            .collect();
        let ops = written(&project, translated, &TranslatorConfig::default());
        session.apply(Edit {
            label: "translate".to_owned(),
            ops,
        })?;
        let translations: Vec<Option<String>> = session
            .project()
            .blocks(page)?
            .into_iter()
            .map(|(_, block)| block.translation.as_ref().map(|text| text.content.text()))
            .collect();
        assert_eq!(translations, [None, Some("Cat".to_owned())]);
        Ok(())
    }

    #[test]
    fn spanish_answers_open_their_exclamations_and_questions() {
        let es = langid!("es");
        for (answer, marked) in [
            ("!Hola!", "¡Hola!"),
            ("?Qué?", "¿Qué?"),
            ("Hola!", "¡Hola!"),
            ("Qué?", "¿Qué?"),
            ("Ven aquí! Corre!", "¡Ven aquí! ¡Corre!"),
            ("«¡Corre!» (¿seguro?)", "«¡Corre!» (¿seguro?)"),
            ("«Corre!»", "«¡Corre!»"),
            ("\"Corre!\"", "\"¡Corre!\""),
            ("(Corre!)", "(¡Corre!)"),
            ("—Corre!", "—¡Corre!"),
            ("Dijo «corre!» y salió.", "Dijo «¡corre!» y salió."),
            ("«!Hola!»", "«¡Hola!»"),
            ("!?", "!?"),
            ("Qué!?", "Qué!?"),
            ("El Sr. López corre!", "¡El Sr. López corre!"),
        ] {
            assert_eq!(spanish_marks(&es, answer), marked, "{answer}");
        }
        // Only Spanish opens its marks, in any of its variants.
        assert_eq!(spanish_marks(&langid!("es-MX"), "Corre!"), "¡Corre!");
        assert_eq!(spanish_marks(&langid!("en"), "Run!"), "Run!");
    }

    #[test]
    fn a_language_cldr_doesnt_name_fails() {
        let language = LanguageIdentifier::try_from_str("xx").expect("a tag");
        assert!(name(&language).is_err());
    }

    #[test]
    fn instructions_follow_the_whole_template() {
        let template = system(&TranslatorConfig::default(), &[], &Memory::default(), &[])
            .expect("English names it");
        let config = TranslatorConfig {
            instructions: indoc! {"

                シャーレはSchaleと訳す。

                敬称は残す。

            "}
            .to_owned(),
            ..Default::default()
        };
        assert_eq!(
            system(&config, &[], &Memory::default(), &[]).expect("English names it"),
            formatdoc! {"
                {template}

                シャーレはSchaleと訳す。

                敬称は残す。",
                template = template,
            }
        );
    }

    #[test]
    fn the_glossary_reaches_the_prompt_only_where_the_page_holds_it() {
        let glossary = vec![
            GlossaryTerm {
                source: "Abe".to_owned(),
                target: "Abejorro".to_owned(),
                protected: false,
            },
            GlossaryTerm {
                source: "TITAN".to_owned(),
                target: String::new(),
                protected: true,
            },
            GlossaryTerm {
                source: "Lyosha".to_owned(),
                target: "Leosha".to_owned(),
                protected: false,
            },
        ];
        let texts = vec!["Abe, look at TITAN!".to_owned()];
        let prompt = system(
            &TranslatorConfig::default(),
            &glossary,
            &Memory::default(),
            &texts,
        )
        .expect("English names it");
        assert!(
            prompt.contains(r#"- Translate "Abe" as "Abejorro"."#),
            "{prompt}"
        );
        assert!(
            prompt.contains(r#"- Keep "TITAN" exactly as written"#),
            "{prompt}"
        );
        assert!(!prompt.contains("Leosha"), "{prompt}");
        // A block that is exactly a term needs no model.
        assert_eq!(exact(&glossary, " abe ").as_deref(), Some("Abejorro"));
        assert_eq!(exact(&glossary, "TITAN").as_deref(), Some("TITAN"));
        assert_eq!(exact(&glossary, "Abe, look"), None);
    }

    #[test]
    fn the_memory_reuses_a_repeat_and_hints_at_a_near_one() {
        let memory = vec![
            MemoryEntry {
                source: "Wait for me!".to_owned(),
                target: "¡Espérame!".to_owned(),
                language: Some(langid!("es")),
            },
            MemoryEntry {
                source: "The train leaves at dawn".to_owned(),
                target: "El tren sale al amanecer".to_owned(),
                language: Some(langid!("es")),
            },
        ];
        // Case and spacing don't make a new line; ¿?¡! do, exactly.
        assert_eq!(
            Memory::new(memory.clone())
                .exact(" wait  for me! ")
                .as_deref(),
            Some("¡Espérame!")
        );
        assert_eq!(Memory::new(memory.clone()).exact("Wait for me?"), None);
        assert_eq!(Memory::new(memory.clone()).exact("Wait for me"), None);
        assert_eq!(Memory::new(memory.clone()).exact("¡Wait for me!"), None);
        assert_eq!(Memory::new(memory.clone()).exact("Wait for us!"), None);
        // A near line reaches the prompt; an unrelated page's doesn't.
        let texts = vec!["The train leaves at noon".to_owned()];
        let prompt = system(
            &TranslatorConfig::default(),
            &[],
            &Memory::new(memory.clone()),
            &texts,
        )
        .expect("English names it");
        assert!(prompt.contains("El tren sale al amanecer"), "{prompt}");
        assert!(!prompt.contains("Espérame"), "{prompt}");
        // Indexed once, the newest entry wins and a blank target
        // neither answers nor hints, however often it is asked.
        let indexed = Memory::new(vec![
            MemoryEntry {
                source: "Wait for me!".to_owned(),
                target: "¡Espérame!".to_owned(),
                language: Some(langid!("es")),
            },
            MemoryEntry {
                source: "wait for me!".to_owned(),
                target: "¡Aguántame!".to_owned(),
                language: Some(langid!("es")),
            },
            MemoryEntry {
                source: "The train leaves at dawn".to_owned(),
                target: " ".to_owned(),
                language: Some(langid!("es")),
            },
        ]);
        for _ in 0..3 {
            assert_eq!(
                indexed.exact("Wait for me!").as_deref(),
                Some("¡Aguántame!")
            );
            assert_eq!(indexed.prompt(&texts), None);
        }
        // Recording replaces a source's entry and keeps the newest last.
        let kept = recorded(
            &memory,
            vec![MemoryEntry {
                source: "wait for me!".to_owned(),
                target: "¡Aguántame!".to_owned(),
                language: Some(langid!("es")),
            }],
        );
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[1].target, "¡Aguántame!");
        // The same line in another target language is its own entry.
        let kept = recorded(
            &kept,
            vec![MemoryEntry {
                source: "wait for me".to_owned(),
                target: "Attends-moi !".to_owned(),
                language: Some(langid!("fr")),
            }],
        );
        assert_eq!(kept.len(), 3);
    }
}
