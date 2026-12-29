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
