import type { GlossaryTerm, RichText } from '@koharu/ipc/protocol'

/** The two cases the western type bar sets a whole text in, as a comic's
 * lettering is either shouted in capitals or set as sentences. */
export type TextCase = 'uppercase' | 'sentence'

/** `text` in `mode`, with the glossary's own writing put back: a term's
 * target, or a protected term's source, keeps its exact capitals either
 * way, so a name the glossary spells «McRae» never becomes «MCRAE» or
 * «mcrae». Sentence case lowers everything else and raises the first
 * letter of each sentence, past its opening marks. */
export function recase(text: string, mode: TextCase, glossary: GlossaryTerm[] = []): string {
  const changed = mode === 'uppercase' ? text.toLocaleUpperCase() : sentenceCase(text)
  return restoreGlossary(changed, glossary)
}

/** Every span of `content` recased, its marks and ruby kept; the sentence
 * state carries across spans, so a span starting mid-sentence stays low. */
export function recaseSpans(
  content: RichText,
  mode: TextCase,
  glossary: GlossaryTerm[] = [],
): RichText {
  let start = true
  return content.map((span) => {
    const insert =
      mode === 'uppercase' ? span.insert.toLocaleUpperCase() : sentenceCase(span.insert, start)
    start = endsSentence(span.insert)
    return { ...span, insert: restoreGlossary(insert, glossary) }
  })
}

function sentenceCase(text: string, start = true): string {
  let raise = start
  let out = ''
  for (const char of text.toLocaleLowerCase()) {
    if (raise && /\p{L}/u.test(char)) {
      out += char.toLocaleUpperCase()
      raise = false
    } else {
      out += char
      if ('.!?…'.includes(char)) raise = true
      else if (/\p{L}|\p{N}/u.test(char)) raise = false
    }
  }
  return out
}

/** Whether `text` ends a sentence, so the next span opens one. */
function endsSentence(text: string): boolean {
  return /[.!?…]["'»”’)\]]*\s*$/u.test(text)
}

function restoreGlossary(text: string, glossary: GlossaryTerm[]): string {
  let out = text
  const terms = glossary
    .map((term) => (term.protected ? term.source : term.target))
    .filter((term): term is string => Boolean(term?.trim()))
    .sort((a, b) => b.length - a.length)
  for (const term of terms) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'giu')
    out = out.replace(pattern, term)
  }
  return out
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
