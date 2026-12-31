import { describe, expect, it } from 'vitest'

import {
  clampReaderZoom,
  nextReaderZoom,
  readerAdaptiveBackground,
  readerCameraBetween,
  readerCentre,
  readerDirection,
  readerGuidedCamera,
  readerGuidedStep,
  readerPanels,
  readerPathBounds,
  readerPageAtProgress,
  readerProfileSettings,
  readerProgress,
  readerReadingTime,
  readerThumbnailOrder,
  readerPan,
  readerSwipe,
  readerZoomAt,
  sanitizeReaderSettings,
  spreadingPages,
  wheelTurn,
} from '@/lib/reader'

describe('reader direction', () => {
  it('follows Etapas when nothing else says, western by default', () => {
    expect(readerDirection(undefined, null, undefined)).toBe('ltr')
    expect(readerDirection(undefined, null, 'western')).toBe('ltr')
    expect(readerDirection(undefined, null, 'manga')).toBe('rtl')
  })

  it('lets a saved choice and then the chapter win', () => {
    expect(readerDirection(undefined, 'rtl', 'western')).toBe('rtl')
    expect(readerDirection('ltr', 'rtl', 'manga')).toBe('ltr')
    expect(readerDirection('vertical', 'rtl', 'manga')).toBe('ltr')
  })
})

describe('reader wheel', () => {
  it('advances a western comic on two fingers down and a manga on two fingers up', () => {
    expect(wheelTurn(-120, 'ltr')).toBe(1)
    expect(wheelTurn(120, 'ltr')).toBe(-1)
    expect(wheelTurn(120, 'rtl')).toBe(1)
    expect(wheelTurn(-120, 'rtl')).toBe(-1)
  })
})

describe('reader pages', () => {
  it('follows orientation only in Automática, keeping a strip single', () => {
    expect(spreadingPages('auto', true, false)).toBe(true)
    expect(spreadingPages('auto', false, false)).toBe(false)
    expect(spreadingPages('auto', true, true)).toBe(false)
    expect(spreadingPages('one', true, false)).toBe(false)
    expect(spreadingPages('double', false, false)).toBe(true)
  })
})

describe('reader zoom', () => {
  const fit = { zoom: 0.5, x: 100, y: 50, turn: 0, about_x: 0, about_y: 0 }

  it('clamps to 100–400 % and steps 100 → 200 → 400 → 100', () => {
    expect(clampReaderZoom(0.5)).toBe(1)
    expect(clampReaderZoom(9)).toBe(4)
    expect(nextReaderZoom(1)).toBe(2)
    expect(nextReaderZoom(1.4)).toBe(2)
    expect(nextReaderZoom(2.5)).toBe(4)
    expect(nextReaderZoom(4)).toBe(1)
  })

  it('keeps the page point under the pointer while zooming', () => {
    const zoomed = readerZoomAt(fit, 1, 2, { x: 300, y: 250 })
    expect(zoomed.zoom).toBe(1)
    // The page point under (300, 250) was ((300-100)/0.5, (250-50)/0.5) = (400, 400);
    // at zoom 1 it still sits at the pointer.
    expect(400 * zoomed.zoom + zoomed.x).toBe(300)
    expect(400 * zoomed.zoom + zoomed.y).toBe(250)
  })

  it('pans only within the overflow the zoom created', () => {
    const zoomed = readerZoomAt(fit, 1, 2, { x: 500, y: 400 })
    const panned = readerPan(zoomed, fit, 2, { width: 1000, height: 800 }, -9999, 9999)
    expect(panned.x).toBe(fit.x - 500)
    expect(panned.y).toBe(fit.y + 400)
  })
})

describe('reader gestures', () => {
  it('turns on a horizontal drag, by direction, and ignores short or vertical drags', () => {
    expect(readerSwipe(-80, 5, 1000, 'ltr')).toBe(1)
    expect(readerSwipe(80, 5, 1000, 'ltr')).toBe(-1)
    expect(readerSwipe(80, 5, 1000, 'rtl')).toBe(1)
    expect(readerSwipe(-20, 0, 1000, 'ltr')).toBe(0)
    expect(readerSwipe(-80, 80, 1000, 'ltr')).toBe(0)
  })

  it('reserves the centre strip from page turns', () => {
    expect(readerCentre(500, 1000)).toBe(true)
    expect(readerCentre(100, 1000)).toBe(false)
    expect(readerCentre(900, 1000)).toBe(false)
  })
})

describe('reader thumbnails', () => {
  it('lays the strip out in reading order, right to left for manga', () => {
    expect(readerThumbnailOrder(4, 'ltr')).toEqual([0, 1, 2, 3])
    expect(readerThumbnailOrder(4, 'rtl')).toEqual([3, 2, 1, 0])
    expect(readerThumbnailOrder(0, 'ltr')).toEqual([])
  })

  it('maps progress to pages and back', () => {
    expect(readerProgress(0, 5)).toBe(0)
    expect(readerProgress(2, 5)).toBe(0.5)
    expect(readerProgress(4, 5)).toBe(1)
    expect(readerPageAtProgress(0, 5)).toBe(0)
    expect(readerPageAtProgress(0.5, 5)).toBe(2)
    expect(readerPageAtProgress(1, 5)).toBe(4)
    expect(readerPageAtProgress(2, 5)).toBe(4)
  })

  it('shows reading time as minutes and seconds, hours when it passes one', () => {
    expect(readerReadingTime(0)).toBe('0:00')
    expect(readerReadingTime(65)).toBe('1:05')
    expect(readerReadingTime(3661)).toBe('1:01:01')
  })
})

describe('reader guided', () => {
  it('bounds paths and widens a panel to its balloons', () => {
    expect(readerPathBounds('M10 20 H110 V80 H10 Z')).toEqual({ x0: 10, y0: 20, x1: 110, y1: 80 })
    const panels = readerPanels(
      [
        {
          kind: 'panel',
          outline: 'M0 0 H100 V100 H0 Z',
          children: [{ kind: 'balloon', outline: 'M80 -10 H130 V40 H80 Z' }],
        },
        { kind: 'panel', outline: 'M0 0 H1000 V1000 H0 Z' },
      ],
      { width: 1000, height: 1000 },
    )
    expect(panels).toEqual([{ x0: 0, y0: -10, x1: 130, y1: 100 }])
  })

  it('centres a panel with margin and steps across pages', () => {
    const camera = readerGuidedCamera(
      { x0: 100, y0: 50, x1: 300, y1: 150 },
      { width: 1000, height: 800 },
      0,
    )
    expect(camera.zoom).toBe(5)
    expect(200 * camera.zoom + camera.x).toBe(500)
    expect(100 * camera.zoom + camera.y).toBe(400)
    expect(readerGuidedStep(0, 3, 1)).toEqual({ panel: 1, pageBy: 0, land: null })
    expect(readerGuidedStep(2, 3, 1)).toEqual({ panel: null, pageBy: 1, land: 'first' })
    expect(readerGuidedStep(0, 3, -1)).toEqual({ panel: null, pageBy: -1, land: 'last' })
    expect(readerGuidedStep(null, 0, 1).pageBy).toBe(1)
    const between = readerCameraBetween(camera, { ...camera, zoom: 10, x: 0 }, 0.5)
    expect(between.zoom).toBeCloseTo(Math.sqrt(50))
  })
})

describe('reader settings', () => {
  it('sanitizes persisted settings and applies profiles', () => {
    const settings = sanitizeReaderSettings({
      profile: 'nope',
      direction: 'sideways',
      pages: 'many',
      guided: true,
      guidedMargin: 9,
      brightness: 1,
      background: 'plaid',
    })
    expect(settings.profile).toBe('custom')
    expect(settings.direction).toBeNull()
    expect(settings.pages).toBe('auto')
    expect(settings.guided).toBe(true)
    expect(settings.guidedMargin).toBe(0.2)
    expect(settings.brightness).toBe(40)
    expect(settings.background).toBe('auto')
    expect(readerProfileSettings('manga')).toMatchObject({ direction: 'rtl', pages: 'auto' })
    expect(readerProfileSettings('strip')).toMatchObject({ direction: 'ltr', pages: 'one' })
    expect(readerProfileSettings('guided')).toMatchObject({ guided: true })
  })

  it('takes the adaptive background from the page borders, softened', () => {
    const width = 20
    const height = 20
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4
        const border = x === 0 || y === 0 || x === width - 1 || y === height - 1
        pixels[at] = border ? 200 : 0
        pixels[at + 1] = border ? 100 : 0
        pixels[at + 2] = border ? 50 : 0
        pixels[at + 3] = 255
      }
    }
    const [r, g, b, a] = readerAdaptiveBackground(pixels, width, height)
    expect(r).toBeGreaterThan(g)
    expect(g).toBeGreaterThan(b)
    expect(r).toBeLessThan(200 / 255)
    expect(a).toBe(1)
    expect(readerAdaptiveBackground([], 0, 0)).toEqual([0.07, 0.07, 0.07, 1])
  })
})
