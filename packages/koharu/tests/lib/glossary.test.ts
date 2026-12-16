import { describe, expect, it } from 'vitest'

import { cleanGlossary, glossaryJson, parseGlossary } from '@/lib/glossary'

describe('series glossary', () => {
  it('keeps protected terms and drops rows that say nothing', () => {
    expect(
      cleanGlossary([
        { source: ' Abe ', target: ' Abejorro ', protected: false },
        { source: 'TITAN', target: 'ignored', protected: true },
        { source: '', target: 'x', protected: false },
        { source: 'Lyosha', target: '', protected: false },
        { source: 'abe', target: 'Abejorro II', protected: false },
      ]),
    ).toEqual([
      { source: 'abe', target: 'Abejorro II' },
      { source: 'TITAN', protected: true },
    ])
  })

  it('imports its own JSON and one term a line', () => {
    const terms = [
      { source: 'Abe', target: 'Abejorro' },
      { source: 'TITAN', protected: true },
    ]
    expect(parseGlossary(glossaryJson(terms))).toEqual(terms)
    expect(parseGlossary('Abe\tAbejorro\nLyosha => Leosha\n!TITAN\n\nnoise')).toEqual([
      { source: 'Abe', target: 'Abejorro' },
      { source: 'Lyosha', target: 'Leosha' },
      { source: 'TITAN', protected: true },
    ])
    expect(parseGlossary('[not json')).toEqual([])
  })
})
