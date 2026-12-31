import { describe, expect, it } from 'vitest'

import {
  clampReaderZoom,
  nextReaderZoom,
  readerCentre,
  readerDirection,
  readerPageAtProgress,
  readerProgress,
  readerReadingTime,
  readerThumbnailOrder,
  readerPan,
  readerSwipe,
  readerZoomAt,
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
