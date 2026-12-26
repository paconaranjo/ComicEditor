'use client'

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragMoveEvent,
  type Modifier,
} from '@dnd-kit/core'
import { useMutation } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import {
  Brush,
  createLucideIcon,
  Eye,
  EyeOff,
  Folder,
  Image as ImageIcon,
  Lock,
  LockOpen,
  MessageCircle,
  PanelsTopLeft,
  Shapes,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import { type MouseEvent, type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LayersMenu } from '@/components/editor/LayersMenu'
import {
  dropMoves,
  findLayer,
  isBlockLayer,
  isContainer,
  isRemovableLayer,
  isTextLayer,
  layerActions,
  layerRows,
  numbering,
  outermostLayers,
  plainText,
  type BlockLayer,
  type Drop,
  type LayerActions,
  type Part,
} from '@/lib/document'
import { send, usePage } from '@/lib/queries'
import { deleteLayers, moveLayers, setLocked, setPartVisibility, setVisibility } from '@/lib/scene'
import { useKoharuStore } from '@/lib/store'
import { type Layer, type LayerId } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { Slider } from '@koharu/ui/components/slider'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'

/** The shown page's layers in reading order, the first panel read at the top with its balloons
 * and texts under it, each a row to select, show, lock, fade, or delete, a block's with its
 * clean-up and mask. */
export function LayersPanel() {
  const { t } = useTranslation()
  const page = usePage().data
  const selected = useKoharuStore((state) => state.selectedLayers)
  const selectLayers = useKoharuStore((state) => state.selectLayers)
  const [expandedLayer, setExpandedLayer] = useState<LayerId | null>(
    selected.length === 1 ? (selected[0] ?? null) : null,
  )
  const anchor = useRef<LayerId | null>(null)

  useEffect(() => {
    setExpandedLayer(selected.length === 1 ? (selected[0] ?? null) : null)
  }, [selected])

  const rows = useMemo(() => (page ? layerRows(page.layers) : []), [page])
  const numberingHidden = useKoharuStore((state) => state.hiddenLabels.includes('numbering'))
  const labels = useMemo(
    () => (page && !numberingHidden ? numbering(page.layers) : new Map<LayerId, string>()),
    [page, numberingHidden],
  )
  const pickedPart = (layer: Layer) =>
    isBlockLayer(layer)
      ? (['cleanup', 'mask'] as const).find((part) => selected.includes(layer[part]?.id ?? ''))
      : undefined
  // The first selected row in reading order scrolls into view; selecting more below it, as a
  // range does, scrolls nothing.
  const topmost = rows.find(
    ({ placed: { layer } }) => selected.includes(layer.id) || pickedPart(layer),
  )?.placed.layer.id
  const topmostRow = useRef<HTMLDivElement>(null)
  useEffect(() => {
    topmostRow.current?.scrollIntoView({ block: 'nearest' })
  }, [topmost])
  // A drag of rows: the layers it carries, in the scene's order, and where it would put them now.
  const [drag, setDrag] = useState<{ layers: LayerId[]; drop: Drop | null } | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  // What the right-click menu acts on, read as it opens, so it keeps its items while it closes.
  const [actions, setActions] = useState<LayerActions | null>(null)

  const deletion = useMutation({
    mutationFn: (layer: LayerId) => deleteLayers([layer]),
    onSuccess: (_, layer) => {
      if (selected.includes(layer)) {
        selectLayers(selected.filter((selectedLayer) => selectedLayer !== layer))
      }
      setExpandedLayer((current) => (current === layer ? null : current))
    },
  })

  if (!page) return <EmptyInspector>{t('inspector.selectPage')}</EmptyInspector>

  /** What a drag shows under the pointer: its top row's name, and how many more it carries. */
  const draggedName = (layers: LayerId[]) => {
    const index = rows.findIndex((row) => layers.includes(row.placed.layer.id))
    const first = rows[index]?.placed.layer
    const name = first ? numberedName(first, index, labels.get(first.id), t) : ''
    return layers.length > 1 ? `${name} +${layers.length - 1}` : name
  }

  /** A drag carries every selected layer, with those inside it, when it starts on a selected row,
   * else that row's. */
  const carried = (layer: LayerId) =>
    selected.includes(layer) ? outermostLayers(page.layers, selected) : [layer]

  /** Where the pointer is over the row under it: its top or bottom quarter puts the layers above
   * or below it in the list, and a container's middle into it; another row's halves, above or
   * below. The list runs in the scene's order, so above is before it in the scene and below
   * after it, which also draws it on top. Only a place the scene allows. */
  const follow = ({ active, over, activatorEvent, delta }: DragMoveEvent) => {
    const layers = drag?.layers ?? carried(String(active.id))
    const target = over ? findLayer(page.layers, String(over.id))?.layer : undefined
    const start = activatorEvent as PointerEvent
    let drop: Drop | null = null
    if (over && target && 'clientY' in start) {
      const at = (start.clientY + delta.y - over.rect.top) / over.rect.height
      const zone: Drop['zone'] = isContainer(target)
        ? at < 0.25
          ? 'before'
          : at > 0.75
            ? 'after'
            : 'inside'
        : at < 0.5
          ? 'before'
          : 'after'
      const candidate = { target: target.id, zone }
      if (dropMoves(page.layers, layers, candidate)) drop = candidate
    }
    setDrag({ layers, drop })
  }

  /** A click on a block's part picks it for the brush, and Shift shows or hides it, as a click
   * and a Shift-click on a layer mask's thumbnail do. */
  const pickPart = (block: BlockLayer, part: Part, toggle: boolean) => {
    const layer = block[part]
    if (!layer) return
    if (toggle) {
      send(setPartVisibility, block.id, part, !layer.visible)
      return
    }
    anchor.current = block.id
    selectLayers([layer.id])
  }

  // Modifier semantics mirror the page rail: ctrl/meta toggles, shift selects a display range.
  const selectLayer = (layer: LayerId, additive: boolean, range: boolean) => {
    if (!additive && !range) {
      anchor.current = layer
      if (selected.length === 1 && selected[0] === layer) {
        setExpandedLayer((current) => (current === layer ? null : layer))
        return
      }
      selectLayers([layer])
      setExpandedLayer(layer)
      return
    }
    const order = rows.map((row) => row.placed.layer.id)
    const anchorIndex = anchor.current ? order.indexOf(anchor.current) : -1
    if (range && anchorIndex >= 0) {
      const targetIndex = order.indexOf(layer)
      const span = order.slice(
        Math.min(anchorIndex, targetIndex),
        Math.max(anchorIndex, targetIndex) + 1,
      )
      selectLayers(additive ? [...selected, ...span] : span)
      return
    }
    anchor.current = layer
    selectLayers(
      selected.includes(layer)
        ? selected.filter((selectedLayer) => selectedLayer !== layer)
        : [...selected, layer],
    )
  }

  /** A right-click on a selected layer opens the menu for every selected one, and on another selects
   * it first, as Photoshop's Layers panel does. */
  const openMenu = (layer: LayerId) => {
    const within = selected.includes(layer)
    if (!within) selectLayer(layer, false, false)
    setActions(layerActions(page.layers, within ? selected : [layer]))
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={({ active }) => setDrag({ layers: carried(String(active.id)), drop: null })}
        onDragMove={follow}
        onDragCancel={() => setDrag(null)}
        onDragEnd={() => {
          const moves = drag?.drop ? dropMoves(page.layers, drag.layers, drag.drop) : null
          setDrag(null)
          if (moves?.length) send(moveLayers, moves)
        }}
      >
        <ScrollArea className='min-h-0 flex-1'>
          <div className='py-0.5'>
            <LayersMenu actions={actions}>
              {rows.map(({ placed, depth }, index) => {
                const { layer } = placed
                return (
                  <LayerRow
                    key={layer.id}
                    ref={layer.id === topmost ? topmostRow : undefined}
                    layer={layer}
                    index={index}
                    label={labels.get(layer.id)}
                    depth={depth}
                    selected={selected.includes(layer.id)}
                    picked={pickedPart(layer)}
                    onPick={(part, toggle) => isBlockLayer(layer) && pickPart(layer, part, toggle)}
                    expanded={expandedLayer === layer.id}
                    onMenu={() => openMenu(layer.id)}
                    onSelect={(event) =>
                      selectLayer(layer.id, event.ctrlKey || event.metaKey, event.shiftKey)
                    }
                    onToggle={() => send(setVisibility, [layer.id], !layer.visible, null)}
                    onLock={() => send(setLocked, [layer.id], !layer.locked)}
                    lockedAbove={placed.ancestors.some((ancestor) => ancestor.locked)}
                    carried={[...placed.ancestors, layer].some(({ id }) =>
                      drag?.layers.includes(id),
                    )}
                    drop={drag?.drop?.target === layer.id ? drag.drop.zone : undefined}
                    onDelete={
                      isRemovableLayer(placed) ? () => deletion.mutate(layer.id) : undefined
                    }
                  />
                )
              })}
            </LayersMenu>{' '}
            {rows.length === 0 && <EmptyInspector>{t('layers.empty')}</EmptyInspector>}
          </div>
        </ScrollArea>
        <DragOverlay dropAnimation={null} modifiers={[besidePointer]}>
          {drag && (
            <div className='w-fit max-w-56 truncate rounded-md border border-border bg-popover px-2 py-1 text-[11px] font-medium shadow-sm'>
              {draggedName(drag.layers)}
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  )
}

function LayerRow({
  ref,
  layer,
  index,
  label,
  depth,
  selected,
  picked,
  expanded,
  onMenu,
  onSelect,
  onPick,
  onToggle,
  onLock,
  lockedAbove,
  carried,
  drop,
  onDelete,
}: {
  ref: Ref<HTMLDivElement> | undefined
  layer: Layer
  index: number
  /** Its simple number, for a panel or a text; balloons carry none. */
  label: string | undefined
  depth: number
  selected: boolean
  /** The block's part selected for the brush, if one is. */
  picked: Part | undefined
  expanded: boolean
  /** A right-click on it, before the panel's menu opens. */
  onMenu: () => void
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void
  onPick: (part: Part, toggle: boolean) => void
  onToggle: () => void
  onLock: () => void
  /** Whether a layer above it is locked, so it can't be dragged or faded, nor its lock changed. */
  lockedAbove: boolean
  /** Whether the drag in progress carries it. */
  carried: boolean
  /** Where the drag in progress would put its layers relative to this row's layer in the scene:
   * before it shows above the row, after it below, as the list reads. */
  drop: Drop['zone'] | undefined
  onDelete?: () => void
}) {
  const { t } = useTranslation()
  const name = numberedName(layer, index, label, t)
  const detail =
    isBlockLayer(layer) && layer.role
      ? t(`layers.roles.${layer.role}`)
      : t(`layers.kinds.${layer.kind}`)
  const Icon = layerIcon(layer)
  const block = isBlockLayer(layer) ? layer : null
  const locked = layer.locked || lockedAbove
  const handle = useDraggable({ id: layer.id, disabled: locked })
  const target = useDroppable({ id: layer.id })
  return (
    <div
      ref={ref}
      className='group min-w-0 px-1 py-px'
      onContextMenu={onMenu}
      style={{ paddingLeft: `${depth * 10 + 4}px` }}
    >
      <div
        data-selected={selected || picked !== undefined}
        data-expanded={expanded}
        data-carried={carried}
        data-drop={drop === 'inside'}
        className='min-w-0 overflow-hidden rounded-lg transition-colors duration-150 data-[carried=true]:opacity-50 data-[drop=true]:bg-primary/10 data-[drop=true]:ring-1 data-[drop=true]:ring-primary data-[selected=true]:bg-accent motion-reduce:transition-none'
      >
        <div
          ref={(element) => {
            handle.setNodeRef(element)
            target.setNodeRef(element)
          }}
          {...handle.listeners}
          className='relative flex min-w-0 items-center gap-0.5'
        >
          {(drop === 'before' || drop === 'after') && (
            <span
              aria-hidden='true'
              className={`pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary ${drop === 'before' ? '-top-px' : '-bottom-px'}`}
            />
          )}
          <button
            type='button'
            aria-label={t('layers.edit', { name })}
            aria-expanded={expanded}
            className='flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring/25'
            onClick={onSelect}
          >
            <Icon className='size-3.5 shrink-0 text-muted-foreground' />
            <span className='min-w-0 flex-1'>
              <span className='block truncate text-[11px] font-medium'>{name}</span>
              <span className='block truncate text-[9px] leading-3 text-muted-foreground'>
                {detail}
              </span>
            </span>
          </button>
          {block &&
            (['cleanup', 'mask'] as const).map((part) => (
              <PartButton
                key={part}
                block={block}
                part={part}
                name={name}
                picked={picked === part}
                onPick={(toggle) => onPick(part, toggle)}
              />
            ))}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type='button'
                  aria-label={
                    layer.locked ? t('layers.unlock', { name }) : t('layers.lock', { name })
                  }
                  aria-pressed={layer.locked}
                  disabled={lockedAbove}
                  className='grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/25 disabled:pointer-events-none disabled:opacity-50'
                  onClick={onLock}
                />
              }
            >
              {layer.locked ? (
                <Lock className='size-3.5' />
              ) : (
                <LockOpen className='size-3.5 opacity-40' />
              )}
            </TooltipTrigger>
            <TooltipContent side='left'>
              {layer.locked ? t('layers.locked') : t('layers.unlocked')}
            </TooltipContent>
          </Tooltip>
          <button
            type='button'
            aria-label={layer.visible ? t('layers.hide', { name }) : t('layers.show', { name })}
            className='grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/25'
            onClick={onToggle}
          >
            {layer.visible ? <Eye className='size-3.5' /> : <EyeOff className='size-3.5' />}
          </button>
        </div>
        {expanded && (
          <div className='animate-in duration-150 fade-in slide-in-from-top-1 motion-reduce:animate-none'>
            <LayerEditor layer={layer} label={label} locked={locked} onDelete={onDelete} />
          </div>
        )}
      </div>
    </div>
  )
}

function LayerEditor({
  layer,
  label,
  locked,
  onDelete,
}: {
  layer: Layer
  label: string | undefined
  locked: boolean
  onDelete?: () => void
}) {
  const { t } = useTranslation()
  const name = numberedName(layer, 0, label, t)
  const [opacity, setOpacity] = useState(layer.opacity * 100)
  const editor = useRef<HTMLDivElement>(null)

  // It opens in view, under its row.
  useEffect(() => {
    editor.current?.scrollIntoView({ block: 'nearest' })
  }, [])

  useEffect(() => {
    setOpacity(layer.opacity * 100)
  }, [layer.id, layer.opacity])

  const fade = useMutation({
    mutationFn: (next: number) => setVisibility([layer.id], null, next / 100),
    onError: () => setOpacity(layer.opacity * 100),
  })

  return (
    <div ref={editor} className='grid min-w-0 gap-1.5 px-1.5 pt-0.5 pb-1.5'>
      <div className='flex min-w-0 items-center gap-1.5'>
        <span className='shrink-0 text-[8px] font-medium text-muted-foreground uppercase'>
          {t('inspector.opacity')}
        </span>
        <div className='flex min-w-0 flex-1 items-center gap-1.5'>
          <Slider
            aria-label={t('layers.opacityLabel', { name })}
            min={0}
            max={100}
            step={1}
            value={opacity}
            disabled={locked}
            className='[&_[data-slot=slider-thumb]]:size-2'
            onValueChange={setOpacity}
            onValueCommitted={(next) => fade.mutate(next)}
          />
          <span className='w-7 shrink-0 text-right text-[8px] text-muted-foreground tabular-nums'>
            {Math.round(opacity)}%
          </span>
        </div>
        {onDelete && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  aria-label={t('layers.delete', { name })}
                  className='size-5 rounded-md text-muted-foreground hover:text-foreground'
                  onClick={onDelete}
                />
              }
            >
              <Trash2 className='size-3' />
            </TooltipTrigger>
            <TooltipContent side='left'>{t('layers.delete', { name })}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  )
}

// Drawn on lucide's grid, in its two-unit strokes, so they sit with its icons.
const turned = 'rotate(-45 12 12)'

/** A bandage on the diagonal, as Photoshop's healing tools draw theirs. */
const Healing = createLucideIcon('healing', [
  ['rect', { x: '3', y: '7', width: '18', height: '10', rx: '2', transform: turned, key: 'strip' }],
  ['path', { d: 'M7 7v10M17 7v10', transform: turned, key: 'pad' }],
  [
    'path',
    {
      d: 'M10.5 10.5h.01M13.5 10.5h.01M10.5 13.5h.01M13.5 13.5h.01',
      transform: turned,
      key: 'dots',
    },
  ],
])

/** Photoshop's layer mask symbol, a frame round a filled disc. The disc takes no stroke, which
 * would grow it by a unit all round and outweigh the row's other icons. */
const LayerMask = createLucideIcon('layer-mask', [
  ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2', key: 'frame' }],
  ['circle', { cx: '12', cy: '12', r: '4', fill: 'currentColor', stroke: 'none', key: 'disc' }],
])

/** A block's clean-up or mask on its row: the clean-up as a bandage, as Photoshop's healing tools
 * draw theirs, since it heals the art under the source text, and the mask as a layer mask. Ringed
 * while the brush paints it and crossed out in red while hidden, as a layer mask's thumbnail is. */
function PartButton({
  block,
  part,
  name,
  picked,
  onPick,
}: {
  block: BlockLayer
  part: Part
  name: string
  picked: boolean
  onPick: (toggle: boolean) => void
}) {
  const { t } = useTranslation()
  const layer = block[part]
  if (!layer) return null
  const label = t(`layers.parts.${part}`)
  const Icon = part === 'cleanup' ? Healing : LayerMask
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type='button'
            aria-label={t('layers.parts.pick', { part: label, name })}
            aria-pressed={picked}
            data-part={part}
            data-picked={picked}
            className='relative grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/25 data-[picked=true]:bg-primary/15 data-[picked=true]:text-primary data-[picked=true]:ring-1 data-[picked=true]:ring-primary'
            onClick={(event) => onPick(event.shiftKey)}
          />
        }
      >
        <Icon className={layer.visible ? 'size-3.5' : 'size-3.5 opacity-40'} />
        {!layer.visible && (
          <X className='absolute inset-0 m-auto size-4 text-destructive' strokeWidth={2.5} />
        )}
      </TooltipTrigger>
      <TooltipContent side='left'>
        {label}
        <span className='ml-2 opacity-60'>{t('layers.parts.toggle')}</span>
      </TooltipContent>
    </Tooltip>
  )
}

/** A drag's chip below and right of the pointer, as a system drag image sits, rather than over
 * its row's place, so the row under the pointer stays readable. */
const besidePointer: Modifier = ({ transform, activatorEvent, activeNodeRect }) =>
  activatorEvent instanceof PointerEvent && activeNodeRect
    ? {
        ...transform,
        x: transform.x + activatorEvent.clientX - activeNodeRect.left + 12,
        y: transform.y + activatorEvent.clientY - activeNodeRect.top + 12,
      }
    : transform

function EmptyInspector({ children }: { children: React.ReactNode }) {
  return (
    <div className='px-4 py-8 text-center text-[10px] leading-4 text-muted-foreground'>
      {children}
    </div>
  )
}

function layerIcon(layer: Layer): typeof Type {
  switch (layer.kind) {
    case 'group':
      return Folder
    case 'raster':
      return Brush
    case 'text':
    case 'block':
      return Type
    case 'panel':
      return PanelsTopLeft
    case 'balloon':
      return MessageCircle
    case 'shape':
      return Shapes
    case 'mask':
      return LayerMask
    default:
      return ImageIcon
  }
}

function localizedLayerName(
  layer: Layer,
  index: number,
  label: string | undefined,
  t: TFunction,
): string {
  if (layer.name) return layer.name
  if (isTextLayer(layer) || isBlockLayer(layer)) {
    const words = isTextLayer(layer)
      ? plainText(layer).trim()
      : plainText(layer.translation).trim() || plainText(layer.source).trim()
    if (words) return words
    return label ? t(`layers.kinds.${layer.kind}`) : t('layers.textName', { index: index + 1 })
  }
  return t(`layers.kinds.${layer.kind}`)
}

/** A layer's name with its simple number before it, as `4 · Hola`, so a panel and a text
 * carry the same number in Layers, Story, the canvas, and the PSD; a balloon carries none
 * and reads by its kind. The kind beside the name tells a panel `1` from a text `1`. */
function numberedName(
  layer: Layer,
  index: number,
  label: string | undefined,
  t: TFunction,
): string {
  const name = localizedLayerName(layer, index, label, t)
  return label ? `${label} · ${name}` : name
}
