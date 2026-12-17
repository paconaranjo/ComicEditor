'use client'

import { useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { useKoharuStore } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'

/** The restoration preview over the canvas: before and after fitted to the
 * same box (a 2x or 4x result shows at the page's screen size, so the
 * slider compares the same framing), a divider dragged over the image
 * itself (Pointer Events, as native drag does not start in WebView2) or
 * with the range below, and Apply or Discard before the next stage runs.
 * The wheel zooms towards the cursor to inspect detail; Alt-drag (or the
 * middle button) pans while zoomed, and a double click fits again. */
export function RestorePreview() {
  const { t } = useTranslation()
  const preview = useKoharuStore((state) => state.restorePreview)
  const [split, setSplit] = useState(50)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ mode: 'split' | 'pan'; x: number; y: number } | null>(null)
  if (!preview) return null

  const moveTo = (clientX: number) => {
    const box = frame.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    const at = ((clientX - box.left - view.x) / (box.width * view.scale)) * 100
    setSplit(Math.min(100, Math.max(0, at)))
  }
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const box = frame.current?.getBoundingClientRect()
    if (!box) return
    const scale = Math.min(8, Math.max(1, view.scale * Math.exp(-event.deltaY * 0.0015)))
    if (scale === 1) {
      setView({ scale: 1, x: 0, y: 0 })
      return
    }
    // Keep the point under the cursor where it is.
    const cx = event.clientX - box.left
    const cy = event.clientY - box.top
    const ratio = scale / view.scale
    setView({ scale, x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio })
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const pan = view.scale > 1 && (event.altKey || event.button === 1)
    drag.current = { mode: pan ? 'pan' : 'split', x: event.clientX, y: event.clientY }
    if (!pan) moveTo(event.clientX)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    if (drag.current.mode === 'split') {
      moveTo(event.clientX)
      return
    }
    const dx = event.clientX - drag.current.x
    const dy = event.clientY - drag.current.y
    drag.current = { ...drag.current, x: event.clientX, y: event.clientY }
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }
  const endDrag = () => {
    drag.current = null
  }

  return (
    <div
      className='absolute inset-0 z-20 flex flex-col bg-background/80 backdrop-blur-sm'
      role='dialog'
      aria-label={t('restore.previewTitle')}
    >
      <div
        ref={frame}
        className='relative min-h-0 flex-1 cursor-ew-resize touch-none overflow-hidden select-none'
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={onWheel}
        onDoubleClick={() => setView({ scale: 1, x: 0, y: 0 })}
      >
        <div
          className='absolute inset-0'
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            transformOrigin: '0 0',
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- object URLs of the page */}
          <img
            src={preview.before}
            alt={t('restore.before')}
            className='pointer-events-none absolute inset-0 h-full w-full object-contain'
            draggable={false}
          />
          {/* eslint-disable-next-line @next/next/no-img-element -- object URLs of the page */}
          <img
            src={preview.after}
            alt={t('restore.after')}
            className='pointer-events-none absolute inset-0 h-full w-full object-contain'
            style={{ clipPath: `inset(0 0 0 ${split}%)` }}
            draggable={false}
          />
          <div
            className='pointer-events-none absolute inset-y-0 w-0.5 bg-primary shadow'
            style={{ left: `${split}%` }}
          >
            <span className='absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground shadow'>
              {'<>'}
            </span>
          </div>
        </div>
        <span className='pointer-events-none absolute top-2 left-2 rounded bg-background/80 px-1.5 py-0.5 text-[10px]'>
          {t('restore.before')}
        </span>
        <span className='pointer-events-none absolute top-2 right-2 rounded bg-background/80 px-1.5 py-0.5 text-[10px]'>
          {t('restore.after')}
        </span>
      </div>
      <div className='flex items-center gap-3 px-4 py-3'>
        <input
          type='range'
          min={0}
          max={100}
          value={split}
          aria-label={t('restore.previewSlider')}
          onChange={(event) => setSplit(Number(event.target.value))}
          className='min-w-0 flex-1 accent-primary'
        />
        <Button
          type='button'
          variant='ghost'
          size='sm'
          aria-label={t('restore.previewZoomReset')}
          onClick={() => setView({ scale: 1, x: 0, y: 0 })}
        >
          {Math.round(view.scale * 100)}%
        </Button>
        <Button type='button' variant='ghost' size='sm' onClick={preview.discard}>
          {t('restore.discard')}
        </Button>
        <Button type='button' size='sm' onClick={preview.apply}>
          {t('restore.apply')}
        </Button>
      </div>
    </div>
  )
}
