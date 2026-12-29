import type { Warp, WarpStyle } from '@koharu/ipc/protocol'

export const WARP_BEND_MIN = -100
export const WARP_BEND_MAX = 100
export const WARP_BEND_STEP = 1

/** A bend as the curve control sets it: whole, within Photoshop's range. */
export function warpBend(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(WARP_BEND_MIN, Math.min(WARP_BEND_MAX, Math.round(value)))
}

/** The warp a style and bend mean; no bend is straight text, stored as no
 * warp at all rather than a deformation of zero. */
export function warpValue(style: WarpStyle, bend: number): Warp | null {
  const amount = warpBend(bend)
  return amount === 0 ? null : { style, bend: amount }
}

/** Whether two warps bend alike, straight counting as no warp. */
export function sameWarp(left: Warp | null | undefined, right: Warp | null | undefined): boolean {
  return (
    (left?.style ?? null) === (right?.style ?? null) && (left?.bend ?? 0) === (right?.bend ?? 0)
  )
}
