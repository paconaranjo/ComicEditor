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
