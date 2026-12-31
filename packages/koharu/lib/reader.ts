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

/** The centre strip of the surface: a tap there shows or hides the thumbnail bar and
 * never turns a page. */
export function readerCentre(x: number, width: number): boolean {
  return width > 0 && x > width * 0.4 && x < width * 0.6
}

/** Page indexes as the thumbnail strip lays them out: a manga strip runs right to
 * left, so its first page sits at the right end. */
export function readerThumbnailOrder(count: number, direction: ReaderDirection): number[] {
  const order = Array.from({ length: Math.max(0, count) }, (_, index) => index)
  return direction === 'rtl' ? order.reverse() : order
}

/** How far through the chapter a page is, 0 at the first page and 1 at the last. */
export function readerProgress(index: number, count: number): number {
  if (count <= 1) return count === 1 ? 1 : 0
  return Math.min(1, Math.max(0, index / (count - 1)))
}

/** The page a point of the progress line stands for, its fraction measured along
 * the reading direction (the line itself runs right to left in manga). */
export function readerPageAtProgress(fraction: number, count: number): number {
  if (count <= 0) return 0
  const clamped = Math.min(1, Math.max(0, fraction))
  return Math.round(clamped * (count - 1))
}

/** Elapsed reading time as the thumbnail bar shows it: minutes and seconds, with
 * hours once it passes one. */
export function readerReadingTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = whole % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`
}

/** A rectangle in page coordinates, as guided reading frames it. */
export interface ReaderBounds {
  x0: number
  y0: number
  x1: number
  y1: number
}

function unionBounds(a: ReaderBounds | null, b: ReaderBounds | null): ReaderBounds | null {
  if (!a) return b
  if (!b) return a
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  }
}

/** The bounds of an SVG path in page coordinates. Control points count, so a
 * curve's bounds may be a little generous; guided reading would rather show
 * air than crop a balloon crossing its panel. */
export function readerPathBounds(path: string): ReaderBounds | null {
  const tokens = path.match(/[MLHVCSTQAZmlhvcstqaz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
  let bounds = null as ReaderBounds | null
  let command = ''
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let index = 0
  const number = () => Number(tokens[index++])
  const point = (px: number, py: number) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    bounds = unionBounds(bounds, { x0: px, y0: py, x1: px, y1: py })
  }
  const pair = (relative: boolean) => {
    const px = number()
    const py = number()
    x = relative ? x + px : px
    y = relative ? y + py : py
    point(x, y)
  }
  while (index < tokens.length) {
    const token = tokens[index]
    if (/^[a-z]$/i.test(token)) {
      command = token
      index += 1
      if (command === 'Z' || command === 'z') {
        x = startX
        y = startY
        point(x, y)
        continue
      }
    }
    if (!command) break
    const relative = command === command.toLowerCase()
    switch (command.toUpperCase()) {
      case 'M':
        pair(relative)
        startX = x
        startY = y
        command = relative ? 'l' : 'L'
        break
      case 'L':
      case 'T':
        pair(relative)
        break
      case 'H':
        x = relative ? x + number() : number()
        point(x, y)
        break
      case 'V':
        y = relative ? y + number() : number()
        point(x, y)
        break
      case 'C':
        pair(relative)
        pair(relative)
        pair(relative)
        break
      case 'S':
      case 'Q':
        pair(relative)
        pair(relative)
        break
      case 'A': {
        number()
        number()
        number()
        number()
        number()
        pair(relative)
        break
      }
      default:
        index += 1
    }
  }
  return bounds !== null && bounds.x1 > bounds.x0 && bounds.y1 > bounds.y0 ? bounds : null
}

interface GuidedLayer {
  kind: string
  outline?: string
  children?: GuidedLayer[]
  source?: { frame?: GuidedFrame; transform?: [number, number, number][] }
  translation?: { frame?: GuidedFrame; transform?: [number, number, number][] } | null
  frame?: GuidedFrame
  transform?: [number, number, number][]
}

type GuidedFrame =
  | 'point'
  | { box: { bounds: { x: number; y: number; width: number; height: number } } }
  | { path: { path: string } }

function transformed(bounds: ReaderBounds, transform?: [number, number, number][]): ReaderBounds {
  if (!transform?.length) return bounds
  const [[a = 1, b = 0, c = 0], [d = 0, e = 1, f = 0], [g = 0, h = 0, i = 1]] = transform
  let result: ReaderBounds | null = null
  for (const [px, py] of [
    [bounds.x0, bounds.y0],
    [bounds.x1, bounds.y0],
    [bounds.x0, bounds.y1],
    [bounds.x1, bounds.y1],
  ]) {
    const w = g * px + h * py + i
    if (!w) continue
    result = unionBounds(result, {
      x0: (a * px + b * py + c) / w,
      y0: (d * px + e * py + f) / w,
      x1: (a * px + b * py + c) / w,
      y1: (d * px + e * py + f) / w,
    })
  }
  return result ?? bounds
}

function textBounds(text?: {
  frame?: GuidedFrame
  transform?: [number, number, number][]
}): ReaderBounds | null {
  const frame = text?.frame
  if (!frame || frame === 'point') return null
  const bounds =
    'box' in frame
      ? {
          x0: frame.box.bounds.x,
          y0: frame.box.bounds.y,
          x1: frame.box.bounds.x + frame.box.bounds.width,
          y1: frame.box.bounds.y + frame.box.bounds.height,
        }
      : readerPathBounds(frame.path.path)
  return bounds ? transformed(bounds, text?.transform) : null
}

function layerBounds(layer: GuidedLayer): ReaderBounds | null {
  let bounds: ReaderBounds | null =
    (layer.kind === 'panel' || layer.kind === 'balloon') && layer.outline
      ? readerPathBounds(layer.outline)
      : null
  if (layer.kind === 'block') {
    bounds = unionBounds(bounds, textBounds(layer.source))
    bounds = unionBounds(bounds, textBounds(layer.translation ?? undefined))
  }
  if (layer.kind === 'text') bounds = unionBounds(bounds, textBounds(layer))
  for (const child of layer.children ?? []) bounds = unionBounds(bounds, layerBounds(child))
  return bounds
}

/** A page's panels in scene (reading) order, each widened to hold the balloons
 * and lettering inside it, so nothing crossing a panel edge is cropped.
 * Panels covering nearly the whole page are not reliable guided stops. */
export function readerPanels(
  layers: GuidedLayer[],
  page: { width: number; height: number },
): ReaderBounds[] {
  const panels: ReaderBounds[] = []
  const walk = (items: GuidedLayer[]) => {
    for (const layer of items) {
      if (layer.kind === 'panel') {
        const bounds = layerBounds(layer)
        if (
          bounds &&
          (bounds.x1 - bounds.x0) * (bounds.y1 - bounds.y0) < page.width * page.height * 0.92
        ) {
          panels.push(bounds)
        }
      } else {
        walk(layer.children ?? [])
      }
    }
  }
  walk(layers)
  return panels
}

/** The camera framing a panel in the middle of the viewport, with `margin`
 * of the panel's own size as air around it. */
export function readerGuidedCamera(
  bounds: ReaderBounds,
  viewport: { width: number; height: number },
  margin: number,
): ReaderCamera {
  const width = Math.max(1, bounds.x1 - bounds.x0)
  const height = Math.max(1, bounds.y1 - bounds.y0)
  const air = 1 + 2 * Math.min(0.25, Math.max(0, margin))
  const zoom = Math.min(viewport.width / (width * air), viewport.height / (height * air))
  return {
    zoom,
    x: viewport.width / 2 - ((bounds.x0 + bounds.x1) / 2) * zoom,
    y: viewport.height / 2 - ((bounds.y0 + bounds.y1) / 2) * zoom,
    turn: 0,
    about_x: viewport.width / 2,
    about_y: viewport.height / 2,
  }
}

/** Between two cameras, eased, for the guided pan/zoom transition. */
export function readerCameraBetween(
  from: ReaderCamera,
  to: ReaderCamera,
  fraction: number,
): ReaderCamera {
  const t = Math.min(1, Math.max(0, fraction))
  const eased = t * t * (3 - 2 * t)
  const mix = (a: number, b: number) => a + (b - a) * eased
  return {
    zoom: Math.exp(mix(Math.log(from.zoom), Math.log(to.zoom))),
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    turn: mix(from.turn, to.turn),
    about_x: to.about_x,
    about_y: to.about_y,
  }
}

/** One guided step: the next panel, or crossing to the next or previous
 * spread (`pageBy`), landing on its first or last panel. */
export function readerGuidedStep(
  panel: number | null,
  count: number,
  by: number,
): { panel: number | null; pageBy: number; land: 'first' | 'last' | null } {
  if (count <= 0 || panel === null) {
    return { panel: null, pageBy: by, land: by > 0 ? 'first' : 'last' }
  }
  const next = panel + by
  if (next >= 0 && next < count) return { panel: next, pageBy: 0, land: null }
  return { panel: null, pageBy: by, land: by > 0 ? 'first' : 'last' }
}

/** Ajustes → Leer (96 phase 4): one shape for the general settings and for
 * a comic's own overrides, so the quick controls and the panel agree. */
export type ReaderProfile = 'western' | 'manga' | 'guided' | 'strip' | 'custom'
export type ReaderBackground = 'auto' | 'dark' | 'light'

export interface ReaderSettings {
  profile: ReaderProfile
  /** Null follows the chapter, then Etapas' reading order. */
  direction: ReaderDirection | null
  pages: ReaderPages
  guided: boolean
  guidedContext: boolean
  /** How dark the context around a guided panel goes, 0–0.85. */
  guidedContextLevel: number
  guidedMargin: number
  guidedTransitionMs: number
  background: ReaderBackground
  /** Night brightness of the viewer only, 40–100 %. */
  brightness: number
  scrollSensitivity: number
}

export const defaultReaderSettings: ReaderSettings = {
  profile: 'custom',
  direction: null,
  pages: 'auto',
  guided: false,
  guidedContext: true,
  guidedContextLevel: 0.55,
  guidedMargin: 0.06,
  guidedTransitionMs: 380,
  background: 'auto',
  brightness: 100,
  scrollSensitivity: 1,
}

const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback

/** A persisted reader setting, made safe to use: known choices only,
 * numbers clamped, anything else back to the default. */
export function sanitizeReaderSettings(value: unknown): ReaderSettings {
  const saved = (value ?? {}) as Partial<ReaderSettings>
  const profiles: ReaderProfile[] = ['western', 'manga', 'guided', 'strip', 'custom']
  return {
    profile: profiles.includes(saved.profile as ReaderProfile)
      ? (saved.profile as ReaderProfile)
      : 'custom',
    direction: saved.direction === 'ltr' || saved.direction === 'rtl' ? saved.direction : null,
    pages: saved.pages === 'one' || saved.pages === 'double' ? saved.pages : 'auto',
    guided: saved.guided === true,
    guidedContext: saved.guidedContext !== false,
    guidedContextLevel: clamp(saved.guidedContextLevel, 0.55, 0, 0.85),
    guidedMargin: clamp(saved.guidedMargin, 0.06, 0, 0.2),
    guidedTransitionMs: clamp(saved.guidedTransitionMs, 380, 0, 900),
    background:
      saved.background === 'dark' || saved.background === 'light' ? saved.background : 'auto',
    brightness: clamp(saved.brightness, 100, 40, 100),
    scrollSensitivity: clamp(saved.scrollSensitivity, 1, 0.5, 2),
  }
}

/** A reading profile as the settings it sets; the rest stays as chosen. */
export function readerProfileSettings(
  profile: Exclude<ReaderProfile, 'custom'>,
): Partial<ReaderSettings> {
  switch (profile) {
    case 'western':
      return { profile, direction: 'ltr', pages: 'auto', guided: false }
    case 'manga':
      return { profile, direction: 'rtl', pages: 'auto', guided: false }
    case 'guided':
      return { profile, pages: 'auto', guided: true, guidedContext: true }
    case 'strip':
      return { profile, direction: 'ltr', pages: 'one', guided: false }
  }
}

/** The adaptive viewer background from a page thumbnail's pixels: the
 * outer border band, trimmed of its extremes, softened toward its own
 * grey so the page melts into the room without a hard frame or glare.
 * Returns straight RGBA 0–1, as the canvas takes it. */
export function readerAdaptiveBackground(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
): [number, number, number, number] {
  const fallback: [number, number, number, number] = [0.07, 0.07, 0.07, 1]
  if (width < 4 || height < 4 || pixels.length < width * height * 4) return fallback
  const bandX = Math.max(1, Math.round(width * 0.04))
  const bandY = Math.max(1, Math.round(height * 0.04))
  const channels: number[][] = [[], [], []]
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= bandX && x < width - bandX && y >= bandY && y < height - bandY) continue
      const at = (y * width + x) * 4
      if (pixels[at + 3] < 128) continue
      for (let channel = 0; channel < 3; channel += 1) {
        channels[channel].push(pixels[at + channel] / 255)
      }
    }
  }
  if (channels[0].length === 0) return fallback
  const trimmed = channels.map((values) => {
    values.sort((a, b) => a - b)
    const cut = Math.floor(values.length * 0.1)
    const kept = values.slice(cut, values.length - cut || undefined)
    return kept.reduce((sum, value) => sum + value, 0) / kept.length
  })
  const grey = trimmed[0] * 0.2126 + trimmed[1] * 0.7152 + trimmed[2] * 0.0722
  // Halfway to grey, then eased away from pure white/black so controls
  // and the page edge both stay readable.
  const softened = trimmed.map((value) => {
    const mixed = value * 0.55 + grey * 0.45
    return Math.min(0.92, Math.max(0.04, mixed * 0.94 + 0.03))
  })
  return [softened[0], softened[1], softened[2], 1]
}
