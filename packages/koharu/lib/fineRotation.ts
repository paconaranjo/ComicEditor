import type { Projection, Text } from '@koharu/ipc/protocol'

export const FINE_ROTATION_MIN = -30
export const FINE_ROTATION_MAX = 30
export const FINE_ROTATION_STEP = 0.1

/** An angle the fine rotation control can show: clamped to its range and
 * rounded to its tenth-of-a-degree step, with -0 shown as 0. */
export function fineRotationAngle(angle: number): number {
  const clamped = Math.max(FINE_ROTATION_MIN, Math.min(FINE_ROTATION_MAX, angle))
  const rounded = Math.round(clamped / FINE_ROTATION_STEP) * FINE_ROTATION_STEP
  return Object.is(rounded, -0) ? 0 : Math.round(rounded * 10) / 10
}

/** The text's current turn in degrees, when its transform is affine and its
 * axes stay square enough for one angle to mean something. A perspective or
 * a skew has no single angle, so the control stays disabled there. */
export function textAngle(text: Text | null | undefined): number | null {
  const transform = text?.transform
  if (!transform) return 0
  if (transform.length !== 2) return null
  const [[a, b], [d, e]] = transform
  const x = Math.hypot(a, d)
  const y = Math.hypot(b, e)
  if (x < 1e-9 || y < 1e-9) return null
  // The local axes must stay perpendicular; a skew would make the top
  // side's angle a lie about the rest of the frame.
  if (Math.abs((a * b + d * e) / (x * y)) > 0.01) return null
  return (Math.atan2(d, a) * 180) / Math.PI
}

function mapPoint(transform: Projection | undefined, x: number, y: number): [number, number] {
  if (!transform || transform.length !== 2) return [x, y]
  const [[a, b, c], [d, e, f]] = transform
  return [a * x + b * y + c, d * x + e * y + f]
}

/** The centre the text turns about, in page pixels: its frame's centre put
 * on the page by its transform. A path frame's centre is its points'
 * bounding box; point text turns about its origin. */
export function textCenter(text: Text | null | undefined): [number, number] {
  const frame = text?.frame
  if (typeof frame === 'object' && frame.box) {
    const { x, y, width, height } = frame.box.bounds
    return mapPoint(text?.transform, x + width / 2, y + height / 2)
  }
  if (typeof frame === 'object' && frame.path) {
    const numbers = (frame.path.path.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    const xs = numbers.filter((_, index) => index % 2 === 0)
    const ys = numbers.filter((_, index) => index % 2 === 1)
    if (xs.length && ys.length) {
      return mapPoint(
        text?.transform,
        (Math.min(...xs) + Math.max(...xs)) / 2,
        (Math.min(...ys) + Math.max(...ys)) / 2,
      )
    }
  }
  return mapPoint(text?.transform, 0, 0)
}

/** The page-space map turning `degrees` about `center`, as a
 * `transform_layer` op takes it. */
export function rotationAbout(degrees: number, center: [number, number]): Projection {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const [cx, cy] = center
  return [
    [cos, -sin, cx - cos * cx + sin * cy],
    [sin, cos, cy - sin * cx - cos * cy],
  ]
}
