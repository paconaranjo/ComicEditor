import { describe, expect, it } from 'vitest'

import { nextZoom } from '@/lib/zoom'

describe('the zoom presets', () => {
  it('steps past the zoom, between presets or on one', () => {
    expect(nextZoom(0.9, 1)).toBe(1)
    expect(nextZoom(1, 1)).toBe(2)
    expect(nextZoom(1, -1)).toBeCloseTo(2 / 3)
    expect(nextZoom(16, 1)).toBeUndefined()
    expect(nextZoom(1 / 48, -1)).toBeUndefined()
  })
})
