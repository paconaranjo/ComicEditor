import { describe, expect, it } from 'vitest'

import {
  cleanMemory,
  memoryEdits,
  memoryJson,
  mergeMemory,
  parseMemory,
  transcriptJson,
} from '@/lib/memory'
import type { LayerId } from '@koharu/ipc/protocol'

describe('translation memory', () => {
  it('keeps one entry per source, the newest last, and drops empty rows', () => {
    expect(
      cleanMemory([
        { source: ' Wait for me! ', target: ' ¡Espérame! ' },
        { source: '', target: 'x' },
        { source: 'noise', target: '' },
        { source: 'wait  for me!', target: '¡Aguántame!' },
      ]),
    ).toEqual([{ source: 'wait  for me!', target: '¡Aguántame!' }])
  })

  it('saves no duplicate for case, spacing, or lettering punctuation, but keeps ¿?¡! exact', () => {
    expect(
      cleanMemory([
        { source: 'Wait for me', target: 'Espérame' },
        { source: '  WAIT   for me... ', target: '¡Espérame!' },
        { source: '"wait for me"', target: 'Aguántame' },
        { source: 'Wait for me!', target: '¡Aguántame!' },
        { source: 'Wait for me?', target: '¿Me esperas?' },
        { source: '¡Wait for me!', target: '¡Espérame a mí!' },
      ]),
    ).toEqual([
      { source: '"wait for me"', target: 'Aguántame' },
      { source: 'Wait for me!', target: '¡Aguántame!' },
      { source: 'Wait for me?', target: '¿Me esperas?' },
      { source: '¡Wait for me!', target: '¡Espérame a mí!' },
    ])
  })

  it('imports its own JSON and one entry a line', () => {
    const entries = [{ source: 'Wait for me!', target: '¡Espérame!' }]
    expect(parseMemory(memoryJson(entries))).toEqual(entries)
    expect(parseMemory('Wait for me!\t¡Espérame!\nRun! => ¡Corre!\n\nnoise')).toEqual([
      { source: 'Wait for me!', target: '¡Espérame!' },
      { source: 'Run!', target: '¡Corre!' },
    ])
    expect(parseMemory('[not json')).toEqual([])
  })

  it('imports over the entry a source matches, without duplicating it', () => {
    expect(
      mergeMemory(
        [
          { source: 'Wait for me!', target: '¡Espérame!' },
          { source: 'Run!', target: '¡Corre!' },
        ],
        [{ source: 'wait  for me!', target: '¡Aguántame!' }],
      ),
    ).toEqual([
      { source: 'Run!', target: '¡Corre!' },
      { source: 'wait  for me!', target: '¡Aguántame!' },
    ])
  })

  it('exports a transcript keeping repeated lines once per balloon, with numbers', () => {
    const entries = [
      { num: '1-1.1.1', source: 'Wait for me!', target: 'Wait for me!' },
      { num: '1-1.2.1', source: 'Wait for me!', target: '¡Espérame!' },
      { num: '2-1', source: 'Run!', target: 'Run!' },
    ]
    expect(JSON.parse(transcriptJson(entries))).toEqual(entries)
    // And it imports back as memory, one entry per source.
    expect(parseMemory(transcriptJson(entries))).toEqual([
      { source: 'Wait for me!', target: '¡Espérame!' },
      { source: 'Run!', target: 'Run!' },
    ])
  })

  it('rewrites the unlocked balloons an import matches', () => {
    const layer = (id: string) => id as LayerId
    expect(
      memoryEdits(
        [{ source: 'Wait for me!', target: '¡Aguántame!' }],
        [
          { layer: layer('a'), source: 'wait for me!', translation: '¡Espérame!', locked: false },
          { layer: layer('b'), source: 'Wait for me!', translation: '¡Espérame!', locked: true },
          { layer: layer('c'), source: 'Wait for me!', translation: '¡Aguántame!', locked: false },
          { layer: layer('d'), source: 'Run!', translation: '¡Corre!', locked: false },
        ],
      ),
    ).toEqual([{ layer: 'a', text: '¡Aguántame!' }])
  })
})
