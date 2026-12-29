import { describe, expect, it } from 'vitest'

import { sameWarp, warpBend, warpValue } from '@/lib/warp'

describe('curved text', () => {
  it('keeps the bend whole and within range', () => {
    expect(warpBend(50.4)).toBe(50)
    expect(warpBend(150)).toBe(100)
    expect(warpBend(-150)).toBe(-100)
    expect(warpBend(Number.NaN)).toBe(0)
  })

  it('stores no bend as straight, not a zero deformation', () => {
    expect(warpValue('arc', 0)).toBeNull()
    expect(warpValue('wave', -25)).toEqual({ style: 'wave', bend: -25 })
    expect(sameWarp(null, warpValue('arc', 0))).toBe(true)
    expect(sameWarp({ style: 'arc', bend: 10 }, { style: 'wave', bend: 10 })).toBe(false)
  })
})
