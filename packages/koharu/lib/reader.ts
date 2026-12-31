export type ReaderDirection = 'rtl' | 'ltr'
export type ReaderPages = 'one' | 'double' | 'auto'

/** The direction pages turn: the chapter's own first, then the viewer's saved choice, then
 * Ajustes → Etapas' reading order, which defaults to western. A vertical strip turns forward
 * downward and to the right. */
export function readerDirection(
  chapter: string | null | undefined,
  chosen: ReaderDirection | null,
  readingOrder: string | null | undefined,
): ReaderDirection {
  if (chapter === 'vertical') return 'ltr'
  if (chapter === 'rtl' || chapter === 'ltr') return chapter
  if (chosen) return chosen
  return readingOrder === 'manga' ? 'rtl' : 'ltr'
}

/** One wheel or trackpad gesture as a page turn. Two fingers down on a trackpad with natural
 * scrolling arrives as a negative deltaY and advances a western comic, as the right arrow does;
 * manga turns the other way. */
export function wheelTurn(deltaY: number, direction: ReaderDirection): number {
  const down = deltaY < 0
  return direction === 'ltr' ? (down ? 1 : -1) : down ? -1 : 1
}

/** Whether two pages show side by side: a manual choice stands whatever the window's shape,
 * while Automática follows its orientation and keeps a vertical strip to one page. */
export function spreadingPages(pages: ReaderPages, wide: boolean, strip: boolean): boolean {
  if (pages === 'double') return true
  if (pages === 'one') return false
  return wide && !strip
}

/** Leer zoom, as a multiple of the fit zoom: 1 is the whole page or spread. */
export const readerZoomMin = 1
export const readerZoomMax = 4

export function clampReaderZoom(ratio: number): number {
  if (!Number.isFinite(ratio)) return readerZoomMin
  return Math.min(readerZoomMax, Math.max(readerZoomMin, ratio))
}

/** Double-tap steps 100 → 200 → 400 → 100 %; an in-between zoom jumps to the next step up. */
export function nextReaderZoom(ratio: number): number {
  if (ratio < 1.5) return 2
  if (ratio < 3) return 4
  return 1
}

export interface ReaderCamera {
  zoom: number
  x: number
  y: number
  turn: number
  about_x: number
  about_y: number
}

/** The camera at `ratio` times the fit zoom, keeping the page point under `point`
 * (CSS pixels from the surface corner) where it is. */
export function readerZoomAt(
  camera: ReaderCamera,
  currentRatio: number,
  ratio: number,
  point: { x: number; y: number },
): ReaderCamera {
  const from = clampReaderZoom(currentRatio)
  const to = clampReaderZoom(ratio)
  const zoom = (camera.zoom / from) * to
  const scale = zoom / camera.zoom
  return {
    ...camera,
    zoom,
    x: point.x - (point.x - camera.x) * scale,
    y: point.y - (point.y - camera.y) * scale,
  }
}

/** Panning cannot lose the page: at `ratio`, the camera may stray from its fit place by
 * half the overflow the zoom created, so an edge of the page stays reachable but no further. */
export function readerPan(
  camera: ReaderCamera,
  fit: ReaderCamera,
  ratio: number,
  viewport: { width: number; height: number },
  dx: number,
  dy: number,
): ReaderCamera {
  const overflow = clampReaderZoom(ratio) - 1
  const limitX = (overflow * viewport.width) / 2
  const limitY = (overflow * viewport.height) / 2
  const clamp = (value: number, centre: number, limit: number) =>
    Math.min(centre + limit, Math.max(centre - limit, value))
  return {
    ...camera,
    x: clamp(camera.x + dx, fit.x, limitX),
    y: clamp(camera.y + dy, fit.y, limitY),
  }
}

/** A horizontal drag at fit zoom as a page turn, or 0 when it is too short or too vertical.
 * Dragging left advances a western comic; manga advances dragging right. */
export function readerSwipe(
  dx: number,
  dy: number,
  width: number,
  direction: ReaderDirection,
): number {
  if (Math.abs(dx) < Math.min(48, width / 10) || Math.abs(dx) <= 1.5 * Math.abs(dy)) return 0
  const left = dx < 0
  return direction === 'ltr' ? (left ? 1 : -1) : left ? -1 : 1
}

/** The centre strip of the surface, reserved for the thumbnail bar (phase 2B): a tap
 * there never turns a page. */
export function readerCentre(x: number, width: number): boolean {
  return width > 0 && x > width * 0.4 && x < width * 0.6
}
