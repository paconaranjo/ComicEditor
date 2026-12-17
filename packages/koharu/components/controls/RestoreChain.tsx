'use client'

import { ChevronDown, ChevronUp, GripVertical, Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { FavoriteStar, useModelFavorites } from '@/components/controls/ModelPicker'
import {
  restoreChain,
  restoreModelInfo,
  restoreModels,
  restorePresets,
  withChain,
} from '@/lib/restore'
import type { RestoreModel, RestorerConfig } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

/** The restoration settings: a preset or a hand-built chain of models
 * (drag to reorder, × to remove, + to add, star for a favorite), the
 * editorial size cap, and the before/after preview switch. Shared by the
 * Run menu and Settings → Pipeline. */
export function RestoreChain({
  value,
  disabled = false,
  onChange,
}: {
  value: RestorerConfig
  disabled?: boolean
  onChange: (next: RestorerConfig) => void
}) {
  const { t } = useTranslation()
  const [favorites, toggleFavorite] = useModelFavorites('restore')
  const [adding, setAdding] = useState(false)
  // Pointer drag state: which row, how far it has travelled, and the
  // index it would land on if dropped now. Native HTML5 drag-and-drop
  // never starts in Pakito's WebView2 even carrying dataTransfer data,
  // so the grip handle drives this with Pointer Events instead.
  const [drag, setDrag] = useState<{ from: number; dy: number; target: number } | null>(null)
  const dragRef = useRef<{
    from: number
    pointerId: number
    startY: number
    height: number
    centers: number[]
    target: number
  } | null>(null)
  const rowRefs = useRef<Array<HTMLLIElement | null>>([])
  const chain = restoreChain(value)
  const preset = value.preset ?? 'clean-scale-comic'

  const editChain = (models: RestoreModel[]) => onChange(withChain(value, models))
  const move = (from: number, to: number) => {
    if (from === to) return
    const next = [...chain]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    editChain(next)
  }
  const startDrag = (index: number) => (event: ReactPointerEvent<HTMLElement>) => {
    if (disabled || event.button !== 0) return
    const rows = rowRefs.current.slice(0, chain.length)
    if (rows.some((row) => row === null)) return
    const rects = rows.map((row) => row!.getBoundingClientRect())
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      from: index,
      pointerId: event.pointerId,
      startY: event.clientY,
      height: rects[index].height,
      centers: rects.map((rect) => rect.top + rect.height / 2),
      target: index,
    }
    setDrag({ from: index, dy: 0, target: index })
  }
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = dragRef.current
    if (!active || event.pointerId !== active.pointerId) return
    const dy = event.clientY - active.startY
    const center = active.centers[active.from] + dy
    // The landing index is how many other rows' centers sit above the
    // dragged row's center now.
    const target = active.centers.filter(
      (other, at) => at !== active.from && other < center,
    ).length
    active.target = target
    setDrag({ from: active.from, dy, target })
  }
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = dragRef.current
    if (!active || event.pointerId !== active.pointerId) return
    dragRef.current = null
    setDrag(null)
    if (event.type === 'pointerup') move(active.from, active.target)
  }
  // How far a resting row steps aside while another is dragged past it:
  // the dragged row's height plus the list gap (gap-0.5 = 2px).
  const shiftFor = (index: number) => {
    if (!drag || !dragRef.current || index === drag.from) return 0
    const step = dragRef.current.height + 2
    if (drag.target > drag.from && index > drag.from && index <= drag.target) return -step
    if (drag.target < drag.from && index >= drag.target && index < drag.from) return step
    return 0
  }
  // Favorites first in the add list, as in every model picker.
  const addable = [...restoreModels].sort(
    (a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)),
  )

  return (
    <div className='grid gap-2'>
      <div className='flex flex-wrap gap-1' role='group' aria-label={t('restore.preset')}>
        {restorePresets.map((candidate) => (
          <Button
            key={candidate}
            type='button'
            variant='ghost'
            size='sm'
            disabled={disabled}
            aria-pressed={preset === candidate}
            className={cn(
              'h-6 rounded-md px-2 text-[11px] font-normal hover:bg-primary/10',
              preset === candidate && 'bg-primary/15 text-foreground',
            )}
            onClick={() => onChange({ ...value, preset: candidate })}
          >
            {t(`restore.presets.${candidate}`)}
          </Button>
        ))}
      </div>

      <ol className='grid select-none gap-0.5' aria-label={t('restore.chain')}>
        {chain.map((model, index) => {
          const info = restoreModelInfo(model)
          const dragging = drag?.from === index
          return (
            <li
              key={`${model}-${index}`}
              ref={(row) => {
                rowRefs.current[index] = row
              }}
              style={{
                transform: `translateY(${dragging ? drag.dy : shiftFor(index)}px)`,
              }}
              className={cn(
                'flex items-center gap-1 rounded-lg px-1 py-1 hover:bg-foreground/[0.04]',
                dragging
                  ? 'relative z-10 bg-background shadow-md'
                  : 'transition-transform duration-150',
              )}
            >
              <span
                aria-hidden
                onPointerDown={startDrag(index)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={cn(
                  'shrink-0 touch-none text-muted-foreground/60',
                  disabled ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
                )}
              >
                <GripVertical className='size-3.5' />
              </span>
              <span className='min-w-0 flex-1'>
                <span className='block truncate text-[11px]'>{info.name}</span>
                <span className='block text-[9px] text-muted-foreground'>
                  {info.scale}× · {info.license}
                  {info.nonCommercial && ` · ${t('restore.nonCommercial')}`}
                </span>
              </span>
              <span className='flex shrink-0 flex-col'>
                <button
                  type='button'
                  disabled={disabled || index === 0}
                  aria-label={t('restore.moveUp', { model: info.name })}
                  className='flex size-4 items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-30'
                  onClick={() => move(index, index - 1)}
                >
                  <ChevronUp className='size-3' />
                </button>
                <button
                  type='button'
                  disabled={disabled || index === chain.length - 1}
                  aria-label={t('restore.moveDown', { model: info.name })}
                  className='flex size-4 items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-30'
                  onClick={() => move(index, index + 1)}
                >
                  <ChevronDown className='size-3' />
                </button>
              </span>
              <FavoriteStar
                name={info.name}
                favorite={favorites.includes(model)}
                onToggle={() => toggleFavorite(model)}
              />
              <button
                type='button'
                disabled={disabled}
                aria-label={t('restore.removeModel', { model: info.name })}
                className='flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50'
                onClick={() => editChain(chain.filter((_, at) => at !== index))}
              >
                <X className='size-3.5' />
              </button>
            </li>
          )
        })}
        {chain.length === 0 && (
          <li className='px-1 py-1 text-[11px] text-muted-foreground'>{t('restore.emptyChain')}</li>
        )}
      </ol>

      {adding ? (
        <div className='grid gap-0.5' aria-label={t('restore.addModel')}>
          {addable.map((info) => (
            <div
              key={info.id}
              className='flex items-center gap-1 rounded-lg px-1 py-1 hover:bg-foreground/[0.04]'
            >
              <button
                type='button'
                disabled={disabled}
                className='min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
                onClick={() => {
                  editChain([...chain, info.id])
                  setAdding(false)
                }}
              >
                <span className='block truncate text-[11px]'>{info.name}</span>
                <span className='block text-[9px] text-muted-foreground'>
                  {t(`restore.models.${info.id}`)} · {info.license}
                  {info.nonCommercial && ` · ${t('restore.nonCommercial')}`}
                </span>
              </button>
              <FavoriteStar
                name={info.name}
                favorite={favorites.includes(info.id)}
                onToggle={() => toggleFavorite(info.id)}
              />
            </div>
          ))}
        </div>
      ) : (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          disabled={disabled}
          className='h-7 justify-start gap-1.5 rounded-md px-2 text-[11px] font-normal text-muted-foreground hover:bg-primary/10 hover:text-foreground'
          onClick={() => setAdding(true)}
        >
          <Plus className='size-3.5' /> {t('restore.addModel')}
        </Button>
      )}

      <div className='grid grid-cols-2 gap-2'>
        <CapField
          label={t('restore.maxWidth')}
          value={value.max_width ?? null}
          disabled={disabled}
          onChange={(max_width) => onChange({ ...value, max_width })}
        />
        <CapField
          label={t('restore.maxPpi')}
          value={value.max_ppi ?? null}
          disabled={disabled}
          onChange={(max_ppi) => onChange({ ...value, max_ppi })}
        />
      </div>
      <p className='text-[9px] leading-snug text-muted-foreground'>{t('restore.capNote')}</p>

      <label className='flex items-center gap-2 text-[11px]'>
        <input
          type='checkbox'
          disabled={disabled}
          checked={value.preview ?? true}
          onChange={(event) => onChange({ ...value, preview: event.target.checked })}
          className='size-3.5 accent-primary'
        />
        {t('restore.preview')}
      </label>
      <p className='text-[9px] leading-snug text-muted-foreground'>{t('restore.previewNote')}</p>
    </div>
  )
}

/** A size cap in pixels or ppi; empty means no cap. */
function CapField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: number | null
  disabled: boolean
  onChange: (next: number | null) => void
}) {
  return (
    <label className='grid gap-0.5 text-[10px] text-muted-foreground'>
      {label}
      <input
        type='number'
        min={0}
        disabled={disabled}
        value={value ?? ''}
        onChange={(event) => {
          const next = event.target.value === '' ? null : Number(event.target.value)
          onChange(next !== null && Number.isFinite(next) && next > 0 ? Math.round(next) : null)
        }}
        className='h-7 rounded-md border border-border/70 bg-transparent px-2 text-[11px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
      />
    </label>
  )
}
