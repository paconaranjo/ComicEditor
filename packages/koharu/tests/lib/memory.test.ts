import { describe, expect, it } from 'vitest'

import { cleanMemory, memoryJson, parseMemory } from '@/lib/memory'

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

  it('imports its own JSON and one entry a line', () => {
    const entries = [{ source: 'Wait for me!', target: '¡Espérame!' }]
    expect(parseMemory(memoryJson(entries))).toEqual(entries)
    expect(parseMemory('Wait for me!\t¡Espérame!\nRun! => ¡Corre!\n\nnoise')).toEqual([
      { source: 'Wait for me!', target: '¡Espérame!' },
      { source: 'Run!', target: '¡Corre!' },
    ])
    expect(parseMemory('[not json')).toEqual([])
  })
})
