'use client'

import { useQuery } from '@tanstack/react-query'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ArrowLeftRight, BookOpen, Frame, Maximize, Minimize, Minus, Plus } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent,
} from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { useTranslation } from 'react-i18next'

import { useCanvasViewport } from '@/components/editor/CanvasWorkspace'
import { useGallery } from '@/lib/gallery'
import { send, thumbnailKey, usePreferences, useProject } from '@/lib/queries'
import {
  clampReaderZoom,
  nextReaderZoom,
  readerCameraBetween,
  readerCentre,
  readerDirection,
  readerGuidedCamera,
  readerGuidedStep,
  readerPanels,
  readerPageAtProgress,
  readerPan,
  readerProgress,
  readerReadingTime,
  readerSwipe,
  readerThumbnailOrder,
  readerZoomAt,
  spreadingPages,
  wheelTurn,
  type ReaderBounds,
  type ReaderCamera,
  type ReaderDirection,
  type ReaderPages,
} from '@/lib/reader'
import { pressesSpace } from '@/lib/shortcuts'
import { useKoharuStore } from '@/lib/store'
import {
  commands,
  type FacingPage,
  type Page,
  type PageId,
  type PageSide,
} from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

/** How near the bottom, in pixels, the pointer brings up the page indicator. */
const indicatorReach = 80

/** The way pages turn when the chapter doesn't say, a viewer's own choice. */
const directionKey = 'koharu.reader.direction'
const pagesKey = 'koharu.reader.pages'
const guidedKey = 'koharu.reader.guided'
const contextKey = 'koharu.reader.guidedContext'
type Turning = ReaderDirection

/** A spread: the indexes of the pages it shows side by side, in reading order. */
type Spread = number[]

/** The chapter's `count` pages as a book's spreads: the first page alone when it stands alone, as a
 * cover does, then two at a time. */
function spreads(count: number, firstAlone: boolean): Spread[] {
  const paired: Spread[] = firstAlone && count > 0 ? [[0]] : []
  for (let index = paired.length; index < count; index += 2) {
    paired.push(index + 1 < count ? [index, index + 1] : [index])
  }
  return paired
}

/** Whether a chapter's first page stands alone in a spread: the side it takes is the one a spread
 * begins on its other side, so it has no page beside it. A chapter that doesn't say has its
 * cover alone. */
function standsAlone(side: PageSide | null | undefined, direction: Turning): boolean {
  if (!side) return true
  return direction === 'rtl' ? side === 'left' : side === 'right'
}

function storedDirection(): Turning | null {
  try {
    const stored = window.localStorage.getItem(directionKey)
    return stored === 'ltr' || stored === 'rtl' ? stored : null
  } catch {
    return null
  }
}

function storedFlag(key: string, fallback: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(key)
    return stored === null ? fallback : stored === '1'
  } catch {
    return fallback
  }
}

function storedPages(): ReaderPages {
  try {
    const stored = window.localStorage.getItem(pagesKey)
    return stored === 'one' || stored === 'double' ? stored : 'auto'
  } catch {
    return 'auto'
  }
}

/** The reader: the open project's pages fit to the window, two at a time as a book's spread while
 * the window is wider than tall, with no editing. Keys, clicks on either half, and the wheel turn
 * pages, in the chapter's direction. */
export function Reader() {
  const { t } = useTranslation()
  const surface = useRef<HTMLDivElement>(null)
  useCanvasViewport(surface)
  const project = useProject().data
  const pages = project?.pages ?? []
  const index = pages.findIndex((page) => page.id === project?.page)
  const reading = useGallery((state) => (project ? state.readings[project.name] : undefined))
  // A webtoon's strip: a chapter its site calls vertical, or an imported image cut into pages,
  // which show its regions.
  const strip = reading?.direction === 'vertical' || pages.some((page) => page.background?.region)
  const [chosen, setChosen] = useState<Turning | null>(storedDirection)
  const readingOrder = usePreferences().data?.pipeline?.detector?.reading_order
  const preferred = readerDirection(undefined, chosen, readingOrder)
  const direction: Turning = readerDirection(reading?.direction, chosen, readingOrder)
  // What a click on the left half and on the right half turns by.
  const [left, right] = direction === 'rtl' ? [1, -1] : [-1, 1]

  const [wide, setWide] = useState(false)
  // Measured before the reader first paints, so it asks for its spread with its layout.
  useLayoutEffect(() => {
    const element = surface.current
    if (!element) return
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      setWide(width > height)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const [pagesMode, setPagesMode] = useState<ReaderPages>(storedPages)
  const spreading = spreadingPages(pagesMode, wide, strip)
  const [shifted, setShifted] = useState(false)
  const firstAlone = standsAlone(reading?.firstPage, direction) !== shifted
  const spreadsShown = spreading
    ? spreads(pages.length, firstAlone)
    : pages.map((_, page) => [page])
  const at = spreadsShown.findIndex((spread) => spread.includes(index))

  // A spread shows its first page, with the next facing it: on its left as Japanese manga reads.
  const facing = (spread: Spread): FacingPage | null => {
    const page = spread[1] === undefined ? undefined : pages[spread[1]]
    return page ? { page: page.id, side: direction === 'rtl' ? 'left' : 'right' } : null
  }
  const sent = useRef<{ page: PageId; facing: string | null } | null>(null)
  const show = (spread: Spread | undefined) => {
    const page = spread && pages[spread[0]]
    if (!page) return
    const beside = facing(spread)
    sent.current = { page: page.id, facing: beside && `${beside.page}:${beside.side}` }
    send(commands.show, page.id, beside)
  }
  const guidedTurn = useRef<((by: number) => void) | null>(null)
  const turn = (by: number) =>
    guidedTurn.current ? guidedTurn.current(by) : show(spreadsShown[at + by])
  // The spread holding the page shown, which another page shown from elsewhere moves to; the
  // canvas's facing page goes with any other show.
  const spread = spreadsShown[at]
  const wanted = spread && facing(spread)
  const wantedKey = wanted ? `${wanted.page}:${wanted.side}` : null
  const first = spread && pages[spread[0]]?.id
  useEffect(() => {
    if (!project?.page || !first) return
    const shownFacing = sent.current?.page === project.page ? sent.current.facing : null
    if (first === project.page && wantedKey === shownFacing) return
    show(spread)
  })
  // Leaving, the project shows the page alone again, as the editor does; the canvas dropped the
  // facing page with this element.
  useEffect(
    () => () => {
      const shown = sent.current
      if (shown?.facing) send(commands.show, shown.page, null)
    },
    [],
  )

  // Guided reading (96 phase 3): each panel enlarged and centred, with no
  // frame and no panel numbers; the context around it dims, or goes clean.
  const [guided, setGuided] = useState(() => storedFlag(guidedKey, false))
  const [guidedContext, setGuidedContext] = useState(() => storedFlag(contextKey, true))
  const [guidedMargin, setGuidedMargin] = useState(0.06)
  const [panelAt, setPanelAt] = useState<number | null>(null)
  const panelAtRef = useRef<number | null>(null)
  const pendingPanel = useRef<'first' | 'last' | null>(null)
  const guidedCamera = useRef<ReaderCamera | null>(null)
  const [guidedCameraShown, setGuidedCameraShown] = useState<ReaderCamera | null>(null)
  const [guidedAnimating, setGuidedAnimating] = useState(false)
  const guidedAnimation = useRef(0)
  const spreadIds = spread?.map((pageIndex) => pages[pageIndex]?.id).filter(Boolean) as
    | PageId[]
    | undefined
  const guidedPages = useQuery({
    queryKey: [
      'reader-guided',
      spreadIds?.join(','),
      spreadIds?.map((id) => project?.revisions[id]).join(','),
    ],
    queryFn: async () =>
      Promise.all(
        (spreadIds ?? []).map(
          async (page) => (await commands.query({ query: 'get_page', page })) as Page,
        ),
      ),
    enabled: guided && Boolean(spreadIds?.length),
  })
  const guidedPanels: ReaderBounds[] = (() => {
    if (!guided || !spread || !guidedPages.data) return []
    const result: ReaderBounds[] = []
    spread.forEach((pageIndex, place) => {
      const summary = pages[pageIndex]
      const page = guidedPages.data[place]
      if (!summary || !page) return
      // Where this page lies in the spread, as the canvas places it: the
      // facing page beside the shown one, each centred on its height.
      const other = spread.length > 1 ? pages[spread[1 - place]] : undefined
      const height = Math.max(summary.size.height, other?.size.height ?? 0)
      const offsetX =
        spread.length < 2
          ? 0
          : place === 0
            ? direction === 'rtl'
              ? (other?.size.width ?? 0)
              : 0
            : direction === 'rtl'
              ? 0
              : (pages[spread[0]]?.size.width ?? 0)
      const offsetY = (height - summary.size.height) / 2
      for (const bounds of readerPanels(page.layers, summary.size)) {
        result.push({
          x0: bounds.x0 + offsetX,
          y0: bounds.y0 + offsetY,
          x1: bounds.x1 + offsetX,
          y1: bounds.y1 + offsetY,
        })
      }
    })
    return result
  })()
  const guidedReady = guided && !guidedPages.isLoading
  const guidedReliable = guidedReady && guidedPanels.length > 0
  const activePanel =
    guidedReliable && panelAt !== null
      ? guidedPanels[Math.min(panelAt, guidedPanels.length - 1)]
      : undefined
  const moveGuidedCamera = useCallback((target: ReaderCamera) => {
    guidedCamera.current = target
    setGuidedCameraShown(target)
    const from = useKoharuStore.getState().camera
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    cancelAnimationFrame(guidedAnimation.current)
    if (!from || reduced || from.zoom <= 0) {
      setGuidedAnimating(false)
      send(commands.setCamera, target)
      return
    }
    setGuidedAnimating(true)
    const started = performance.now()
    const step = (now: number) => {
      const fraction = (now - started) / 380
      send(commands.setCamera, readerCameraBetween(from, target, fraction))
      if (fraction < 1) guidedAnimation.current = requestAnimationFrame(step)
      else setGuidedAnimating(false)
    }
    guidedAnimation.current = requestAnimationFrame(step)
  }, [])
  // Landing on a spread in guided mode: first panel, or the last when
  // stepping back across pages; no reliable panels falls back to the page.
  const guidedSpreadKey = spread?.join('-') ?? ''
  const lastGuidedSpread = useRef('')
  useEffect(() => {
    if (!guided) {
      lastGuidedSpread.current = ''
      return
    }
    if (!guidedReady) return
    if (lastGuidedSpread.current === guidedSpreadKey && panelAtRef.current !== null) return
    lastGuidedSpread.current = guidedSpreadKey
    const land = pendingPanel.current
    pendingPanel.current = null
    const next = guidedPanels.length === 0 ? null : land === 'last' ? guidedPanels.length - 1 : 0
    panelAtRef.current = next
    setPanelAt(next)
    if (next === null) {
      guidedCamera.current = null
      setGuidedCameraShown(null)
      send(commands.fit)
    }
    // guidedPanels is rebuilt each render; its length is the signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guided, guidedReady, guidedSpreadKey, guidedPanels.length])
  useEffect(() => {
    if (!guided || !activePanel) return
    const element = surface.current
    const rect = element?.getBoundingClientRect()
    const viewport = {
      width: rect?.width || window.innerWidth,
      height: rect?.height || window.innerHeight,
    }
    moveGuidedCamera(readerGuidedCamera(activePanel, viewport, guidedMargin))
    // activePanel is rebuilt each render; panelAt and the spread name it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guided, panelAt, guidedSpreadKey, guidedMargin, wide, moveGuidedCamera])
  useEffect(() => () => cancelAnimationFrame(guidedAnimation.current), [])
  const chooseGuided = (next: boolean) => {
    setGuided(next)
    try {
      window.localStorage.setItem(guidedKey, next ? '1' : '0')
    } catch {
      // A viewer without storage keeps it for now only.
    }
    lastGuidedSpread.current = ''
    pendingPanel.current = 'first'
    if (!next) {
      panelAtRef.current = null
      setPanelAt(null)
      guidedCamera.current = null
      setGuidedCameraShown(null)
      send(commands.fit)
    }
  }
  const chooseContext = (next: boolean) => {
    setGuidedContext(next)
    try {
      window.localStorage.setItem(contextKey, next ? '1' : '0')
    } catch {
      // A viewer without storage keeps it for now only.
    }
  }

  // Zoom as a multiple of the fit zoom (100–400 %); turning a page restores the fit.
  const [zoomRatio, setZoomRatio] = useState(1)
  const zoomRef = useRef(1)
  const fitCamera = useRef<ReaderCamera | null>(null)
  const [zoomShown, setZoomShown] = useState(false)
  const zoomTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const applyZoom = useCallback((ratio: number, point?: { x: number; y: number }) => {
    const current = useKoharuStore.getState().camera
    const element = surface.current
    if (!current || !element) return
    const to = clampReaderZoom(ratio)
    if (zoomRef.current === 1 && to > 1) fitCamera.current = guidedCamera.current ?? current
    const rect = element.getBoundingClientRect()
    const at = point ?? { x: rect.width / 2, y: rect.height / 2 }
    if (to === 1) {
      if (guidedCamera.current) send(commands.setCamera, guidedCamera.current)
      else send(commands.fit)
      fitCamera.current = null
    } else {
      send(commands.setCamera, readerZoomAt(current, zoomRef.current, to, at))
    }
    zoomRef.current = to
    setZoomRatio(to)
    setZoomShown(true)
    clearTimeout(zoomTimer.current)
    zoomTimer.current = setTimeout(() => setZoomShown(false), 1500)
  }, [])
  const panBy = useCallback((dx: number, dy: number) => {
    const current = useKoharuStore.getState().camera
    const element = surface.current
    if (!current || !element || zoomRef.current <= 1) return
    const rect = element.getBoundingClientRect()
    const fit = fitCamera.current ?? current
    send(
      commands.setCamera,
      readerPan(current, fit, zoomRef.current, { width: rect.width, height: rect.height }, dx, dy),
    )
  }, [])
  // The page shown fits the window, as a reader shows each page whole.
  useEffect(() => {
    if (project?.page) {
      zoomRef.current = 1
      setZoomRatio(1)
      fitCamera.current = null
      if (!guided) send(commands.fit)
    }
    // guided is read as it stands when the page changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.page])
  useHotkeys('=', () => applyZoom(zoomRef.current * 1.25), { preventDefault: true })
  useHotkeys('-', () => applyZoom(zoomRef.current / 1.25), { preventDefault: true })
  useHotkeys('0', () => applyZoom(1), { preventDefault: true })
  guidedTurn.current = guided
    ? (by: number) => {
        zoomRef.current = 1
        setZoomRatio(1)
        fitCamera.current = null
        if (!guidedReliable) {
          pendingPanel.current = by > 0 ? 'first' : 'last'
          show(spreadsShown[at + by])
          return
        }
        const step = readerGuidedStep(panelAtRef.current, guidedPanels.length, by)
        if (step.pageBy === 0 && step.panel !== null) {
          panelAtRef.current = step.panel
          setPanelAt(step.panel)
          return
        }
        pendingPanel.current = step.land
        panelAtRef.current = null
        setPanelAt(null)
        show(spreadsShown[at + step.pageBy])
      }
    : null

  // The thumbnail bar: hidden until a centre tap or M, over a dimmed page, with
  // nothing permanent on the page while it is closed.
  const [thumbnails, setThumbnails] = useState(false)
  const [readingSeconds, setReadingSeconds] = useState(0)
  const readingStarted = useRef(0)
  useEffect(() => {
    readingStarted.current = Date.now()
    setReadingSeconds(0)
  }, [project?.name])
  useEffect(() => {
    if (!thumbnails) return
    const tick = () => setReadingSeconds(Math.floor((Date.now() - readingStarted.current) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [thumbnails])
  useHotkeys('m', () => setThumbnails((open) => !open), { preventDefault: true })
  const stripRef = useRef<HTMLDivElement>(null)
  const stripDrag = useRef<{ x: number; scroll: number; moved: boolean } | null>(null)
  const stripSuppressClick = useRef(Number.NEGATIVE_INFINITY)
  const thumbnailRefs = useRef(new Map<number, HTMLButtonElement>())
  const spreadKey = spread?.join('-') ?? ''
  useEffect(() => {
    if (!thumbnails || !spread) return
    const current = thumbnailRefs.current.get(spread[0])
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    current?.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: reduced ? 'auto' : 'smooth',
    })
    // spreadKey stands for the spread's pages; recentre when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbnails, spreadKey, direction])
  const jumpToPage = (page: number) => {
    const target = spreadsShown.find((candidate) => candidate.includes(page))
    if (!target) return
    if (guided) {
      pendingPanel.current = 'first'
      lastGuidedSpread.current = ''
      panelAtRef.current = null
      setPanelAt(null)
    }
    show(target)
  }

  const forwardKey = direction === 'rtl' ? 'arrowleft' : 'arrowright'
  const backwardKey = direction === 'rtl' ? 'arrowright' : 'arrowleft'
  useHotkeys([forwardKey, 'arrowdown', 'pagedown'], () => turn(1), { preventDefault: true })
  useHotkeys('space', () => turn(1), { preventDefault: true, ignoreEventWhen: pressesSpace })
  useHotkeys('shift+space', () => turn(-1), { preventDefault: true, ignoreEventWhen: pressesSpace })
  useHotkeys([backwardKey, 'arrowup', 'pageup'], () => turn(-1), { preventDefault: true })
  useHotkeys('home', () => show(spreadsShown[0]), { preventDefault: true })
  useHotkeys('end', () => show(spreadsShown.at(-1)), { preventDefault: true })

  // One turn for each wheel gesture, not each of its events.
  const wheeling = useRef(0)
  const wheel = (event: WheelEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    // Ctrl+wheel, which is also how a trackpad pinch arrives, zooms at the pointer.
    if (event.ctrlKey) {
      applyZoom(zoomRef.current * Math.exp(-event.deltaY * 0.0015), point)
      return
    }
    // Zoomed in, the wheel pans instead of turning.
    if (zoomRef.current > 1) {
      panBy(-event.deltaX, -event.deltaY)
      return
    }
    const now = performance.now()
    if (now - wheeling.current < 250 || Math.abs(event.deltaY) < 4) return
    wheeling.current = now
    turn(wheelTurn(event.deltaY, direction))
  }

  // Pointer gestures: tap a side to turn, double-tap to step the zoom, drag to pan while
  // zoomed or to turn at fit, two fingers to pinch. The centre never turns: it toggles the thumbnail bar.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    startX: number
    startY: number
    lastX: number
    lastY: number
    pinch?: { distance: number; ratio: number }
    moved: boolean
  } | null>(null)
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null)
  const pendingTap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const suppressClick = useRef(0)
  const localPoint = (event: PointerEvent) => {
    const rect = (surface.current as HTMLDivElement).getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width }
  }
  const pointerDown = (event: PointerEvent) => {
    const point = localPoint(event)
    pointers.current.set(event.pointerId, point)
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      gesture.current = {
        startX: point.x,
        startY: point.y,
        lastX: point.x,
        lastY: point.y,
        moved: true,
        pinch: { distance: Math.hypot(a.x - b.x, a.y - b.y), ratio: zoomRef.current },
      }
      clearTimeout(pendingTap.current)
    } else {
      gesture.current = {
        startX: point.x,
        startY: point.y,
        lastX: point.x,
        lastY: point.y,
        moved: false,
      }
    }
  }
  const pointerMove = (event: PointerEvent) => {
    const point = localPoint(event)
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, point)
    const current = gesture.current
    if (!current) return
    if (current.pinch && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      const distance = Math.hypot(a.x - b.x, a.y - b.y)
      if (current.pinch.distance > 0) {
        applyZoom(current.pinch.ratio * (distance / current.pinch.distance), {
          x: (a.x + b.x) / 2,
          y: (a.y + b.y) / 2,
        })
      }
      return
    }
    const dx = point.x - current.lastX
    const dy = point.y - current.lastY
    current.lastX = point.x
    current.lastY = point.y
    if (Math.hypot(point.x - current.startX, point.y - current.startY) > 8) current.moved = true
    if (current.moved && zoomRef.current > 1) panBy(dx, dy)
  }
  const pointerUp = (event: PointerEvent) => {
    const point = localPoint(event)
    pointers.current.delete(event.pointerId)
    const current = gesture.current
    if (pointers.current.size > 0) return
    gesture.current = null
    if (!current || current.pinch) return
    suppressClick.current = performance.now()
    if (current.moved) {
      if (zoomRef.current <= 1) {
        const by = readerSwipe(
          point.x - current.startX,
          point.y - current.startY,
          point.width,
          direction,
        )
        if (by) turn(by)
      }
      return
    }
    const now = performance.now()
    const previous = lastTap.current
    if (
      previous &&
      now - previous.time < 300 &&
      Math.hypot(point.x - previous.x, point.y - previous.y) < 40
    ) {
      lastTap.current = null
      clearTimeout(pendingTap.current)
      applyZoom(nextReaderZoom(zoomRef.current), point)
      return
    }
    lastTap.current = { time: now, x: point.x, y: point.y }
    clearTimeout(pendingTap.current)
    pendingTap.current = setTimeout(() => {
      lastTap.current = null
      if (readerCentre(point.x, point.width)) {
        setThumbnails((open) => !open)
        return
      }
      if (zoomRef.current > 1) return
      turn(point.x < point.width / 2 ? left : right)
    }, 260)
  }

  const flip = () => {
    const next: Turning = preferred === 'rtl' ? 'ltr' : 'rtl'
    setChosen(next)
    try {
      window.localStorage.setItem(directionKey, next)
    } catch {
      // A viewer without storage keeps it for now only.
    }
  }

  const choosePages = (next: ReaderPages) => {
    setPagesMode(next)
    try {
      window.localStorage.setItem(pagesKey, next)
    } catch {
      // A viewer without storage keeps it for now only.
    }
  }

  const [fullscreen, setFullscreen] = useState(false)
  const setReaderFullscreen = useKoharuStore((state) => state.setReaderFullscreen)
  const enteredFullscreen = useRef(false)
  const fullscreenRef = useRef(false)
  // The presentation is on although the window never entered fullscreen: a
  // resize that is not a native fullscreen change must not turn it off.
  const presentationOnly = useRef(false)
  const applyFullscreen = useCallback(
    (value: boolean) => {
      fullscreenRef.current = value
      setFullscreen(value)
      setReaderFullscreen(value)
    },
    [setReaderFullscreen],
  )
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    const synchronize = () => {
      void getCurrentWindow()
        .isFullscreen()
        .then((value) => {
          if (disposed) return
          const actual = value || Boolean(document.fullscreenElement)
          // A native F11 the page never sees still resizes the window; follow it, and
          // remember that Leer owns the presentation so leaving Leer leaves it too.
          if (actual && !fullscreenRef.current) enteredFullscreen.current = true
          if (actual) presentationOnly.current = false
          if (!actual && presentationOnly.current) return
          if (!actual) enteredFullscreen.current = false
          applyFullscreen(actual)
        })
        .catch(() => {
          if (!disposed && !presentationOnly.current) {
            applyFullscreen(Boolean(document.fullscreenElement))
          }
        })
    }
    synchronize()
    document.addEventListener('fullscreenchange', synchronize)
    // The CEF runtime toggles fullscreen itself for F11; that arrives here as a resize,
    // not as a DOM fullscreen change.
    void getCurrentWindow()
      .onResized(synchronize)
      .then((stop) => {
        if (disposed) void Promise.resolve(stop()).catch(() => undefined)
        else unlisten = stop
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      document.removeEventListener('fullscreenchange', synchronize)
      if (unlisten) void Promise.resolve(unlisten()).catch(() => undefined)
      // Leaving the reader leaves fullscreen with it, so the editor is never trapped in it.
      setReaderFullscreen(false)
      if (enteredFullscreen.current) {
        enteredFullscreen.current = false
        // The native request can resolve without changing the window while
        // HTML fullscreen is the one actually holding it; leave both, so
        // exiting Leer never leaves the editor in fullscreen.
        void getCurrentWindow()
          .setFullscreen(false)
          .catch(() => undefined)
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined)
        }
      }
    }
  }, [applyFullscreen, setReaderFullscreen])
  const toggleFullscreen = async () => {
    const next = !fullscreenRef.current
    const reached = async () => {
      // setFullscreen resolves once the request is queued on some runtimes; verify the
      // window really changed instead of trusting the promise, or a no-op request leaves
      // the button looking dead and the state claiming fullscreen it never entered.
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const actual =
          (await getCurrentWindow()
            .isFullscreen()
            .catch(() => false)) || Boolean(document.fullscreenElement)
        if (actual === next) return true
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return false
    }
    let done = false
    try {
      await getCurrentWindow().setFullscreen(next)
      done = await reached()
    } catch {
      done = false
    }
    if (!done) {
      try {
        if (next) await document.documentElement.requestFullscreen()
        else if (document.fullscreenElement) await document.exitFullscreen()
        done = await reached()
      } catch {
        done = false
      }
    }
    // Even if the native window refuses fullscreen, Leer still takes the whole window:
    // the app chrome hides (readerFullscreen) so the button visibly does its job, and
    // Esc/the button bring it back. Only claim the presentation, never a native state
    // the window did not reach.
    enteredFullscreen.current = next
    presentationOnly.current = next && !done
    applyFullscreen(next)
    if (!done && !next) {
      // Exiting a presentation the window never entered needs no native call; the
      // chrome returning above is the whole exit.
      enteredFullscreen.current = false
    }
  }
  // No F11 hotkey here: the CEF runtime already toggles the native window for F11, and
  // handling it again in the page would toggle it straight back. The resize listener
  // above follows that change. Esc only leaves a presentation Leer entered itself;
  // native/HTML fullscreen exits on Esc before the page sees it.
  useHotkeys('esc', () => void toggleFullscreen(), { preventDefault: true, enabled: fullscreen })

  // The page indicator stays out of the page's way until the pointer comes near the bottom.
  const [indicating, setIndicating] = useState(false)
  const point = (event: PointerEvent) => {
    const bottom = event.currentTarget.getBoundingClientRect().bottom
    setIndicating(bottom - event.clientY < indicatorReach)
  }

  return (
    <div
      className='relative h-full min-h-0 bg-transparent'
      onPointerMove={point}
      onPointerLeave={() => setIndicating(false)}
    >
      <div
        ref={surface}
        className='absolute inset-0 touch-none'
        onWheel={wheel}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
      >
        {/* The halves turn pages. Painted all but invisibly, so the pointer is the interface's,
            not the canvas's, and reading never edits. */}
        <button
          type='button'
          aria-label={left > 0 ? t('reader.next') : t('reader.previous')}
          className='absolute inset-y-0 left-0 w-1/2 cursor-default bg-black/[0.004] outline-none'
          onClick={() => {
            if (performance.now() - suppressClick.current > 400) turn(left)
          }}
        />
        <button
          type='button'
          aria-label={right > 0 ? t('reader.next') : t('reader.previous')}
          className='absolute inset-y-0 right-0 w-1/2 cursor-default bg-black/[0.004] outline-none'
          onClick={() => {
            if (performance.now() - suppressClick.current > 400) turn(right)
          }}
        />
      </div>
      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-3 flex justify-center transition-opacity duration-150',
          !thumbnails && (indicating || zoomShown)
            ? 'opacity-100'
            : 'opacity-0 focus-within:opacity-100',
        )}
      >
        <div
          className={cn(
            'flex items-center gap-2 rounded-full border border-border/60 bg-[var(--surface-panel)]/90 px-3 py-1 text-[10px] text-muted-foreground shadow-sm backdrop-blur',
            // Hidden controls must not swallow page-turn clicks; they take
            // the pointer only while shown or keyboard-focused.
            !thumbnails && (indicating || zoomShown)
              ? 'pointer-events-auto'
              : 'pointer-events-none focus-within:pointer-events-auto',
          )}
        >
          <span className='tabular-nums'>
            {pages.length === 0
              ? t('reader.noPages')
              : `${spread && spread.length > 1 ? `${spread[0] + 1}–${spread[1] + 1}` : index + 1} / ${pages.length}`}
          </span>
          {guidedReady && !guidedReliable && <span>{t('reader.noPanels')}</span>}
          <div className='flex items-center' role='group' aria-label={t('reader.zoom')}>
            <Button
              size='sm'
              variant='ghost'
              className='h-6 px-1.5 text-[10px]'
              aria-label={t('reader.zoomOut')}
              title={t('reader.zoomOut')}
              onClick={() => applyZoom(zoomRatio / 1.25)}
            >
              <Minus className='size-3' />
            </Button>
            <Button
              size='sm'
              variant='ghost'
              className='h-6 min-w-10 px-1 text-[10px] tabular-nums'
              aria-label={t('reader.zoomReset')}
              title={t('reader.zoomReset')}
              onClick={() => applyZoom(1)}
            >
              {Math.round(zoomRatio * 100)}%
            </Button>
            <Button
              size='sm'
              variant='ghost'
              className='h-6 px-1.5 text-[10px]'
              aria-label={t('reader.zoomIn')}
              title={t('reader.zoomIn')}
              onClick={() => applyZoom(zoomRatio * 1.25)}
            >
              <Plus className='size-3' />
            </Button>
          </div>
          {spreading && (
            <Button
              size='sm'
              variant='ghost'
              className='h-6 gap-1 px-2 text-[10px] aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground'
              aria-pressed={firstAlone}
              onClick={() => setShifted(!shifted)}
            >
              <BookOpen className='size-3' />
              {t('reader.coverAlone')}
            </Button>
          )}
          <div className='flex items-center' role='group' aria-label={t('reader.pages')}>
            {(
              [
                ['one', t('reader.pagesOne')],
                ['double', t('reader.pagesDouble')],
                ['auto', t('reader.pagesAuto')],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size='sm'
                variant='ghost'
                className='h-6 px-2 text-[10px] aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground'
                aria-pressed={pagesMode === value}
                onClick={() => choosePages(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button
            size='sm'
            variant='ghost'
            className='h-6 gap-1 px-2 text-[10px] aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground'
            aria-pressed={guided}
            title={t('reader.guided')}
            onClick={() => chooseGuided(!guided)}
          >
            <Frame className='size-3' />
            {t('reader.guided')}
          </Button>
          {guided && (
            <>
              <Button
                size='sm'
                variant='ghost'
                className='h-6 px-2 text-[10px] aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground'
                aria-pressed={guidedContext}
                title={t('reader.guidedContext')}
                onClick={() => chooseContext(!guidedContext)}
              >
                {t('reader.guidedContext')}
              </Button>
              <input
                type='range'
                min={0}
                max={20}
                value={Math.round(guidedMargin * 100)}
                aria-label={t('reader.guidedMargin')}
                title={t('reader.guidedMargin')}
                className='h-1 w-16 cursor-pointer accent-primary'
                onChange={(event) => setGuidedMargin(Number(event.target.value) / 100)}
              />
            </>
          )}
          <Button
            size='sm'
            variant='ghost'
            className='h-6 px-2 text-[10px]'
            aria-label={fullscreen ? t('reader.exitFullscreen') : t('reader.fullscreen')}
            title={fullscreen ? t('reader.exitFullscreen') : t('reader.fullscreen')}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize className='size-3' /> : <Maximize className='size-3' />}
          </Button>
          {!reading?.direction && (
            <Button size='sm' variant='ghost' className='h-6 gap-1 px-2 text-[10px]' onClick={flip}>
              <ArrowLeftRight className='size-3' />
              {preferred === 'rtl' ? t('reader.rtl') : t('reader.ltr')}
            </Button>
          )}
        </div>
      </div>
      {/* Guided context: everything outside the active panel dims, or goes
          clean, with no frame drawn around the panel itself. */}
      {guided && zoomRatio === 1 && activePanel && guidedCameraShown && (
        <div
          aria-hidden='true'
          className={cn(
            'pointer-events-none absolute transition-opacity duration-200',
            guidedAnimating ? 'opacity-0' : 'opacity-100',
          )}
          style={{
            left: activePanel.x0 * guidedCameraShown.zoom + guidedCameraShown.x,
            top: activePanel.y0 * guidedCameraShown.zoom + guidedCameraShown.y,
            width: (activePanel.x1 - activePanel.x0) * guidedCameraShown.zoom,
            height: (activePanel.y1 - activePanel.y0) * guidedCameraShown.zoom,
            boxShadow: `0 0 0 9999px ${guidedContext ? 'rgba(0,0,0,0.55)' : 'rgb(0,0,0)'}`,
          }}
        />
      )}
      {/* The page dims behind the thumbnail bar; the dimming itself takes no
          pointer, so centre and side taps keep working around the bar. */}
      <div
        aria-hidden='true'
        className={cn(
          'pointer-events-none absolute inset-0 bg-black/45 transition-opacity duration-200',
          thumbnails ? 'opacity-100' : 'opacity-0',
        )}
      />
      {thumbnails && pages.length > 0 && (
        <div className='absolute inset-x-3 bottom-3 rounded-2xl border border-border/60 bg-[var(--surface-panel)]/92 px-3 py-2 shadow-sm backdrop-blur'>
          <div
            ref={stripRef}
            role='group'
            aria-label={t('reader.thumbnails')}
            className='flex touch-pan-x [scrollbar-width:none] items-end gap-2 overflow-x-auto px-1 py-1 [&::-webkit-scrollbar]:hidden'
            onWheel={(event) => {
              const strip = stripRef.current
              if (!strip) return
              strip.scrollLeft += event.deltaY + event.deltaX
            }}
            onPointerDown={(event) => {
              const strip = stripRef.current
              if (!strip || event.pointerType !== 'mouse') return
              stripDrag.current = { x: event.clientX, scroll: strip.scrollLeft, moved: false }
            }}
            onPointerMove={(event) => {
              const strip = stripRef.current
              const drag = stripDrag.current
              if (!strip || !drag) return
              const dx = event.clientX - drag.x
              if (Math.abs(dx) > 5) drag.moved = true
              if (drag.moved) strip.scrollLeft = drag.scroll - dx
            }}
            onPointerUp={() => {
              if (stripDrag.current?.moved) stripSuppressClick.current = performance.now()
              stripDrag.current = null
            }}
            onPointerCancel={() => {
              stripDrag.current = null
            }}
          >
            {readerThumbnailOrder(pages.length, direction).map((pageIndex) => {
              const page = pages[pageIndex]
              const current = spread?.includes(pageIndex) ?? false
              return (
                <button
                  key={page.id}
                  ref={(element) => {
                    if (element) thumbnailRefs.current.set(pageIndex, element)
                    else thumbnailRefs.current.delete(pageIndex)
                  }}
                  type='button'
                  aria-label={t('reader.goToPage', { page: pageIndex + 1 })}
                  aria-current={current ? 'page' : undefined}
                  title={t('reader.goToPage', { page: pageIndex + 1 })}
                  className={cn(
                    'h-24 w-[4.5rem] shrink-0 overflow-hidden rounded-md bg-[var(--surface-well)] transition duration-150 outline-none focus-visible:ring-2 focus-visible:ring-primary/70',
                    // No frame on the current page: full brightness and a
                    // subtle scale against the dimmed rest, nothing more.
                    current ? 'scale-105 opacity-100' : 'opacity-45 hover:opacity-75',
                  )}
                  onClick={() => {
                    if (performance.now() - stripSuppressClick.current > 400) {
                      jumpToPage(pageIndex)
                    }
                  }}
                >
                  <ReaderThumbnail
                    page={page.id}
                    version={project?.revisions[page.id] ?? page.background?.file ?? page.id}
                    root={stripRef}
                  />
                </button>
              )
            })}
          </div>
          <div className='mt-1 flex items-center gap-3 text-[10px] text-muted-foreground tabular-nums'>
            <span>
              {t('reader.pageOf', {
                page: spread && spread.length > 1 ? `${spread[0] + 1}–${spread[1] + 1}` : index + 1,
                total: pages.length,
              })}
            </span>
            <input
              type='range'
              min={0}
              max={1000}
              value={Math.round(readerProgress(index, pages.length) * 1000)}
              dir={direction === 'rtl' ? 'rtl' : 'ltr'}
              aria-label={t('reader.progress')}
              className='h-1 min-w-0 flex-1 cursor-pointer accent-primary'
              onChange={(event) =>
                jumpToPage(readerPageAtProgress(Number(event.target.value) / 1000, pages.length))
              }
            />
            <span aria-label={t('reader.readingTime')}>{readerReadingTime(readingSeconds)}</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** A page's thumbnail in the reader's strip, fetched only once it nears the
 * visible part of the strip, so a long chapter loads a few at a time. */
function ReaderThumbnail({
  page,
  version,
  root,
}: {
  page: string
  version: string
  root: React.RefObject<HTMLDivElement | null>
}) {
  const [near, setNear] = useState(false)
  const [source, setSource] = useState<string | null>(null)
  const holder = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const element = holder.current
    if (!element || near) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true)
      },
      { root: root.current, rootMargin: '240px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [near, root])

  const query = useQuery({
    queryKey: [...thumbnailKey, page, version],
    queryFn: async () => new Uint8Array(await commands.getPageThumbnail(page)),
    enabled: near,
    staleTime: Number.POSITIVE_INFINITY,
    notifyOnChangeProps: ['data', 'isError'],
  })
  const thumbnail = query.data

  useEffect(() => {
    if (!thumbnail) return
    const url = URL.createObjectURL(new Blob([thumbnail.buffer], { type: 'image/webp' }))
    setSource(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [thumbnail])

  return (
    <span ref={holder} className='grid size-full place-items-center'>
      {source ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={source} alt='' draggable={false} className='size-full object-contain' />
      ) : (
        <span aria-hidden='true' className='size-full bg-foreground/[0.04]' />
      )}
    </span>
  )
}
