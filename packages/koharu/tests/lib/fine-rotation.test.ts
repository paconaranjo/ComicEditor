import { describe, expect, it } from 'vitest'

import { fineRotationAngle, rotationAbout, textAngle, textCenter } from '@/lib/fineRotation'

describe('fine rotation', () => {
  it('clamps to -30..30 and rounds to a tenth of a degree', () => {
    expect(fineRotationAngle(-45)).toBe(-30)
    expect(fineRotationAngle(45)).toBe(30)
    expect(fineRotationAngle(1.26)).toBe(1.3)
    expect(fineRotationAngle(-0.01)).toBe(0)
  })

  it('reads the current angle and refuses a skew or perspective', () => {
    const turn = (10 * Math.PI) / 180
    expect(
      textAngle({
        transform: [
          [Math.cos(turn), -Math.sin(turn), 5],
          [Math.sin(turn), Math.cos(turn), 7],
        ],
      }),
    ).toBeCloseTo(10)
    expect(textAngle({})).toBe(0)
    expect(
      textAngle({
        transform: [
          [1, 0.5, 0],
          [0, 1, 0],
        ],
      }),
    ).toBeNull()
    expect(
      textAngle({
        transform: [
          [1, 0, 0],
          [0, 1, 0],
          [0.001, 0, 1],
        ],
      }),
    ).toBeNull()
  })

  it('turns about the frame centre on the page', () => {
    const text = {
      frame: { box: { bounds: { x: 10, y: 20, width: 100, height: 40 } } },
      transform: [
        [1, 0, 100],
        [0, 1, 50],
      ] as [number, number, number][],
    }
    expect(textCenter(text)).toEqual([160, 90])
    const [[a, b, c], [d, e, f]] = rotationAbout(90, [160, 90])
    // The centre stays, and a point right of it lands below it.
    expect([a * 160 + b * 90 + c, d * 160 + e * 90 + f]).toEqual([160, 90])
    expect(a * 170 + b * 90 + c).toBeCloseTo(160)
    expect(d * 170 + e * 90 + f).toBeCloseTo(100)
  })
})
