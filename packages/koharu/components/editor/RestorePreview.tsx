'use client'

import { useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { useKoharuStore } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'

/** The restoration preview over the canvas: before and after fitted to the
 * same box (a 2x or 4x result shows at the page's screen size, so the
 * slider compares the same framing), a divider dragged over the image
 * itself (Pointer Events, as native drag does not start in WebView2) or
 * with the range below, and Apply or Discard before the next stage runs. */
export function RestorePreview() {
  const { t } = useTranslation()
  const preview = useKoharuStore((state) => state.restorePreview)
  const [split, setSplit] = useState(50)
  const frame = useRef<HTMLDivElement>(null)
  if (!preview) return null

  const moveTo = (clientX: number) => {
    const box = frame.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    setSplit(Math.min(100, Math.max(0, ((clientX - box.left) / box.width) * 100)))
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    moveTo(event.clientX)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) moveTo(event.clientX)
  }

  return (
    <div
      className='absolute inset-0 z-20 flex flex-col bg-background/80 backdrop-blur-sm'
      role='dialog'
      aria-label={t('restore.previewTitle')}
    >
      <div
        ref={frame}
        className='relative min-h-0 flex-1 cursor-ew-resize touch-none select-none'
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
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
