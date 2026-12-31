import { describe, expect, it } from 'vitest'

import { pairPages, unpairedReference } from '@/lib/reference'

describe('pairPages', () => {
  it('pairs by order at offset 0', () => {
    expect(pairPages(3, ['a', 'b', 'c'], 0)).toEqual([
      { work: 0, reference: 'a' },
      { work: 1, reference: 'b' },
      { work: 2, reference: 'c' },
    ])
  })

  it('skips an extra cover at offset 1 and leaves the tail unpaired', () => {
    expect(pairPages(3, ['cover', 'a', 'b'], 1)).toEqual([
      { work: 0, reference: 'a' },
      { work: 1, reference: 'b' },
      { work: 2, reference: null },
    ])
    expect(unpairedReference(3, ['cover', 'a', 'b'], 1)).toBe(1)
  })

  it('leaves the head unpaired at offset -1', () => {
    expect(pairPages(2, ['a', 'b'], -1)).toEqual([
      { work: 0, reference: null },
      { work: 1, reference: 'a' },
    ])
  })
})

describe('confidenceLevel', () => {
  it('is green from 95, amber from 80, red below', async () => {
    const { confidenceLevel } = await import('@/lib/reference')
    expect(confidenceLevel(100)).toBe('green')
    expect(confidenceLevel(95)).toBe('green')
    expect(confidenceLevel(94)).toBe('amber')
    expect(confidenceLevel(80)).toBe('amber')
    expect(confidenceLevel(79)).toBe('red')
  })
})

describe('cornersMatrix', () => {
  it('is the identity for unaligned corners', async () => {
    const { cornersMatrix, IDENTITY_CORNERS } = await import('@/lib/reference')
    const values = cornersMatrix(IDENTITY_CORNERS, 200, 300)
      .slice('matrix3d('.length, -1)
      .split(',')
      .map(Number)
    expect(values[0]).toBeCloseTo(1)
    expect(values[5]).toBeCloseTo(1)
    expect(values[12]).toBeCloseTo(0)
    expect(values[13]).toBeCloseTo(0)
  })

  it('translates and scales a shifted placement', async () => {
    const { cornersMatrix } = await import('@/lib/reference')
    const values = cornersMatrix(
      [
        [0.1, 0.2],
        [0.6, 0.2],
        [0.6, 0.7],
        [0.1, 0.7],
      ],
      200,
      300,
    )
      .slice('matrix3d('.length, -1)
      .split(',')
      .map(Number)
    expect(values[0]).toBeCloseTo(0.5)
    expect(values[5]).toBeCloseTo(0.5)
    expect(values[12]).toBeCloseTo(20)
    expect(values[13]).toBeCloseTo(60)
  })
})

describe('transfer planning', () => {
  it('defaults sound effects to pixels and dialogue to editable', async () => {
    const { defaultTransferMode } = await import('@/lib/reference')
    expect(defaultTransferMode('sfx')).toBe('pixels')
    expect(defaultTransferMode('text')).toBe('editable')
    expect(defaultTransferMode('narration')).toBe('editable')
  })

  it('maps a reference box through the confirmed corners', async () => {
    const { mappedBounds, IDENTITY_CORNERS } = await import('@/lib/reference')
    expect(mappedBounds(IDENTITY_CORNERS, [40, 60, 40, 30], [200, 300], [400, 600])).toEqual([
      80, 120, 80, 60,
    ])
    const shifted = mappedBounds(
      [
        [0.1, 0],
        [1.1, 0],
        [1.1, 1],
        [0.1, 1],
      ],
      [0, 0, 100, 300],
      [200, 300],
      [200, 300],
    )
    expect(shifted[0]).toBeCloseTo(20)
    expect(shifted[2]).toBeCloseTo(100)
  })

  it('matches by overlap, leaves the unmatched to be created', async () => {
    const { matchTransfer } = await import('@/lib/reference')
    const targets = [
      {
        id: 'a',
        bounds: [40, 40, 40, 30] as [number, number, number, number],
        locked: false,
        translation: '',
      },
      {
        id: 'b',
        bounds: [120, 40, 40, 30] as [number, number, number, number],
        locked: true,
        translation: 'Mía',
      },
    ]
    expect(
      matchTransfer(
        [
          [42, 41, 38, 28],
          [118, 39, 44, 32],
          [40, 220, 40, 30],
        ],
        targets,
      ),
    ).toEqual([0, 1, null])
  })

  it('calls a different translation a conflict and warns past 1.5×', async () => {
    const { transferConflict, sharpnessWarning } = await import('@/lib/reference')
    expect(transferConflict('Hola mía', 'Hola oficial')).toBe(true)
    expect(transferConflict('Hola  oficial', 'hola oficial')).toBe(false)
    expect(transferConflict('', 'Hola')).toBe(false)
    expect(sharpnessWarning(1600, 1000)).toBe(true)
    expect(sharpnessWarning(1500, 1000)).toBe(false)
  })
})

describe('batch planning', () => {
  it('classifies every page and passes green, amber only when included', async () => {
    const { batchReady, batchState, batchSummary } = await import('@/lib/reference')
    const candidates = [
      { work: 0, reference: 'a', confidence: 97, passed: false },
      { work: 1, reference: 'b', confidence: 88, passed: false },
      { work: 2, reference: 'c', confidence: 60, passed: false },
      { work: 3, reference: null, confidence: null, passed: false },
      { work: 4, reference: 'e', confidence: null, passed: false },
      { work: 5, reference: 'f', confidence: 99, passed: true },
    ]
    expect(candidates.map((candidate) => batchState(candidate))).toEqual([
      'green',
      'amber',
      'red',
      'unpaired',
      'unaligned',
      'passed',
    ])
    expect(batchSummary(candidates)).toEqual({
      green: 1,
      amber: 1,
      red: 1,
      unpaired: 1,
      unaligned: 1,
      passed: 1,
    })
    expect(batchReady(candidates, false).map((candidate) => candidate.work)).toEqual([0])
    expect(batchReady(candidates, true).map((candidate) => candidate.work)).toEqual([0, 1])
  })

  it('passes colour to a page whose texts already passed, in both and colour modes', async () => {
    const { batchReady, batchState } = await import('@/lib/reference')
    const candidates = [
      { work: 0, reference: 'a', confidence: 97, passed: true, colorPassed: false },
      { work: 1, reference: 'b', confidence: 97, passed: true, colorPassed: true },
      { work: 2, reference: 'c', confidence: 60, passed: false, colorPassed: false },
    ]
    expect(candidates.map((candidate) => batchState(candidate, 'both'))).toEqual([
      'green',
      'passed',
      'red',
    ])
    expect(batchReady(candidates, false, 'color').map((candidate) => candidate.work)).toEqual([0])
    expect(batchReady(candidates, false, 'texts')).toEqual([])
  })
})

describe('formatBytes and sameReferencePages', () => {
  it('shows sizes in KB, then MB with one decimal', async () => {
    const { formatBytes } = await import('@/lib/reference')
    expect(formatBytes(0)).toBe('1 KB')
    expect(formatBytes(512 * 1024)).toBe('512 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  it('locates only the same pages in the same order', async () => {
    const { sameReferencePages } = await import('@/lib/reference')
    expect(sameReferencePages(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameReferencePages(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameReferencePages(['a', 'b'], ['a'])).toBe(false)
    expect(sameReferencePages([], [])).toBe(true)
  })
})
