import { send } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands } from '@koharu/ipc/protocol'

/** Photoshop's zoom presets, which Zoom In and Zoom Out step through: below 100%, a screen pixel
 * to 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, or 1.5 page pixels, and above it, whole multiples to 800%,
 * then 1200% and 1600%. The canvas keeps each within its own range. */
export const zoomPresets = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1.5]
  .map((pixels) => 1 / pixels)
  .concat([1, 2, 3, 4, 5, 6, 7, 8, 12, 16])

/** The preset past `zoom` in `direction`, which a fit, the slider, or the wheel may have left
 * between two; a preset the zoom is at, but for rounding through the device's scale, is passed. */
export function nextZoom(zoom: number, direction: 1 | -1): number | undefined {
  return direction > 0
    ? zoomPresets.find((preset) => preset > zoom * (1 + 1e-9))
    : zoomPresets.findLast((preset) => preset < zoom * (1 - 1e-9))
}

/** Photoshop's Zoom In, `1`, and Zoom Out, `-1`: about the view's centre, to the next preset. */
export function zoomStep(direction: 1 | -1) {
  const zoom = useKoharuStore.getState().camera?.zoom
  if (zoom === undefined) return
  const next = nextZoom(zoom, direction)
  if (next !== undefined) send(commands.setZoom, next)
}
