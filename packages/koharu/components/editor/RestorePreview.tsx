'use client'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useKoharuStore } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'

/** The restoration preview over the canvas: before and after fitted to the
 * same box (a 2x or 4x result shows at the page's screen size, so the
 * slider compares the same framing; zooming the canvas afterwards shows
 * the real pixels), a slider between them, and Apply or Discard before
 * the next stage runs. */
export function RestorePreview() {
  const { t } = useTranslation()
  const preview = useKoharuStore((state) => state.restorePreview)
  const [split, setSplit] = useState(50)
  if (!preview) return null
  return (
    <div
      className='absolute inset-0 z-20 flex flex-col bg-background/80 backdrop-blur-sm'
      role='dialog'
      aria-label={t('restore.previewTitle')}
    >
      <div className='relative min-h-0 flex-1'>
        {/* eslint-disable-next-line @next/next/no-img-element -- object URLs of the page */}
        <img
          src={preview.before}
          alt={t('restore.before')}
          className='absolute inset-0 h-full w-full object-contain'
          draggable={false}
        />
        {/* eslint-disable-next-line @next/next/no-img-element -- object URLs of the page */}
        <img
          src={preview.after}
          alt={t('restore.after')}
          className='absolute inset-0 h-full w-full object-contain'
          style={{ clipPath: `inset(0 0 0 ${split}%)` }}
          draggable={false}
        />
        <div
          className='pointer-events-none absolute inset-y-0 w-px bg-primary'
          style={{ left: `${split}%` }}
        />
        <span className='absolute top-2 left-2 rounded bg-background/80 px-1.5 py-0.5 text-[10px]'>
          {t('restore.before')}
        </span>
        <span className='absolute top-2 right-2 rounded bg-background/80 px-1.5 py-0.5 text-[10px]'>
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
