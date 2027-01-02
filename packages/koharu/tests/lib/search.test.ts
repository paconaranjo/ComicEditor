import { describe, expect, it } from 'vitest'

import {
  applyCorrections,
  cleanCorrections,
  findMatches,
  parseCorrections,
  questionedWordSuggestions,
  questionedWords,
  registerDictionary,
  replaceOccurrences,
  spellIssues,
  type SearchEntry,
} from '@/lib/search'
import type { LayerId, PageId } from '@koharu/ipc/protocol'

function entry(partial: Partial<SearchEntry>): SearchEntry {
  return {
    page: 'page-1' as PageId,
    pageNumber: 1,
    label: '4',
    layer: 'block-1' as LayerId,
    field: 'translation',
    text: '',
    approved: false,
    locked: false,
    ...partial,
  }
}

describe('findMatches', () => {
  it('previews whole-word replacements in the chosen boxes, casing kept', () => {
    const entries = [
      entry({ text: 'THE WALACE MODEL, walaces apart' }),
      entry({ field: 'source', text: 'the walace model' }),
      entry({ text: 'Walace again', approved: true }),
      entry({ text: 'walace locked', locked: true }),
    ]
    const matches = findMatches(entries, 'walace', 'Wallace', {
      fields: 'both',
      wholeWord: true,
      caseSensitive: false,
      skipApproved: true,
    })
    expect(matches.map((match) => match.replaced)).toEqual([
      'THE WALLACE MODEL, walaces apart',
      'the Wallace model',
    ])
    expect(matches[0]?.entry.label).toBe('4')
  })

  it('replaces inside words and with case when asked', () => {
    expect(
      replaceOccurrences('Wallace wallace', 'wallace', 'X', {
        wholeWord: false,
        caseSensitive: true,
      }),
    ).toEqual({ text: 'Wallace X', count: 1 })
  })
})

describe('persistent corrections', () => {
  it('applies each rule once, in its box, and finishes instead of looping', () => {
    const rules = cleanCorrections([
      {
        find: 'a',
        replace: 'aa',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'b',
        replace: 'c',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'c',
        replace: 'b',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'resivido',
        replace: 'recibido',
        field: 'translation',
        enabled: false,
        wholeWord: true,
        caseSensitive: false,
      },
    ])
    expect(applyCorrections('a b resivido', rules, 'translation')).toBe('aa b resivido')
    expect(applyCorrections('a b', rules, 'source')).toBe('aa b')
  })

  it('drops self-rules and repeats, and reads its export back', () => {
    const rules = cleanCorrections([
      {
        find: 'Wallace',
        replace: 'wallace',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'walace',
        replace: 'Wallace',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'walace',
        replace: 'Wallace',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
    ])
    expect(rules).toHaveLength(1)
    expect(parseCorrections(JSON.stringify(rules))).toEqual(rules)
    expect(parseCorrections('source: teh => the\nresivido\trecibido')).toEqual([
      {
        find: 'teh',
        replace: 'the',
        field: 'source',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
      {
        find: 'resivido',
        replace: 'recibido',
        field: 'both',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
      },
    ])
  })
})

describe('spellIssues', () => {
  it('suggests in Spanish, English, and French without questioning names', () => {
    const entries = [
      entry({ text: 'Lo he resivido ayer, Wallace' }),
      entry({ field: 'source', text: 'teh model' }),
      entry({ text: 'je lai recu hier' }),
    ]
    const spanish = spellIssues(
      entries.slice(0, 1),
      { source: 'en', translation: 'es' },
      ['Wallace'],
      true,
    )
    expect(spanish.map((issue) => [issue.word, issue.suggestions[0]])).toEqual([
      ['resivido', 'recibido'],
    ])
    const english = spellIssues(entries.slice(1, 2), { source: 'en', translation: 'es' }, [], true)
    expect(english[0]?.suggestions).toContain('the')
    const french = spellIssues(entries.slice(2), { source: 'fr', translation: 'fr' }, [], true)
    expect(french.map((issue) => issue.word)).toContain('recu')
    expect(french.find((issue) => issue.word === 'recu')?.suggestions).toContain('reçu')
  })
})

describe('questionedWords', () => {
  it('names a likely OCR error in the language that fits, names pass', () => {
    expect(questionedWords("I'll kill you myself, CURSED SWORTE")).toContain('SWORTE')
    expect(questionedWords('Lo he resivido ayer')).toContain('resivido')
    expect(questionedWords('Wallace Gromit')).toEqual([])
    expect(questionedWords('')).toEqual([])
    expect(questionedWordSuggestions("I'll kill you myself, CURSED SWORTE")).toContainEqual({
      word: 'SWORTE',
      suggestions: expect.arrayContaining(['sword']),
    })
    expect(questionedWordSuggestions('Wallace Gromit')).toEqual([])
  })

  it('questions the plain typo in a short title whose names defeat the fit', () => {
    registerDictionary('en', ['nexus', 'slide', 'ruin'].join('\n'), 'SET UTF-8')
    // Only NEXUS is known, so no language knows half the words; DLIDE
    // and RUIE still surface, each a single typo from a known word,
    // while TOKYO, with nothing that close, passes.
    expect(questionedWords('DLIDE RUIE TOKYO NEXUS')).toEqual(['DLIDE', 'RUIE'])
  })
})

describe('registerDictionary', () => {
  it('knows derived forms and suggests the form a typo meant', () => {
    registerDictionary(
      'es',
      ['3', 'hablar/AB', 'casa/S', 'recibido'].join('\n'),
      [
        'SET UTF-8',
        'SFX A Y 2',
        'SFX A ar ado ar$',
        'SFX A ar aban ar$',
        'SFX B Y 1',
        'SFX B ar ando ar$',
        'SFX S Y 1',
        'SFX S 0 s [aeiou]$',
      ].join('\n'),
    )
    // Conjugations the affix rules derive are known, not questioned.
    expect(questionedWords('Lo he hablado ayer en casa')).toEqual([])
    expect(questionedWords('Estaban hablando en las casas')).toEqual([])
    // A typo in a derived form is questioned with that form suggested,
    // not only its dictionary lemma.
    expect(questionedWordSuggestions('Lo he hablavan ayer')).toContainEqual({
      word: 'hablavan',
      suggestions: expect.arrayContaining(['hablaban']),
    })
  })
})
