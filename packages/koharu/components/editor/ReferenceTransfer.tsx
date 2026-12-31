'use client'

import { Brush, Check, Eye, EyeOff, Lock, Trash2, TriangleAlert, Undo2, Wand2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { isBlockLayer, isLockedLayer, plainText, walkLayers } from '@/lib/document'
import { formatError } from '@/lib/errors'
import { send, showError, usePageStory } from '@/lib/queries'
import {
  type Box,
  type ConflictChoice,
  type Corners,
  type PassMode,
  type TransferMode,
  defaultTransferMode,
  mappedBounds,
  matchTransfer,
  sharpnessWarning,
  textBounds,
  transferConflict,
} from '@/lib/reference'
import { substitutePatch } from '@/lib/scene'
import {
  commands,
  type BrushStroke,
  type History,
  type PageId,
  type ReferenceBlocks,
  type ReferenceColor,
  type ReferenceTransfer as StoredReport,
  type TransferReport,
} from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

const MODES: TransferMode[] = ['editable', 'pixels', 'both', 'skip']
const MODE_LABEL = {
  editable: 'reference.modeEditable',
  pixels: 'reference.modePixels',
  both: 'reference.modeBoth',
  skip: 'reference.modeSkip',
} as const
const MODE_HINT = {
  editable: 'reference.modeEditableHint',
  pixels: 'reference.modePixelsHint',
  both: 'reference.modeBothHint',
  skip: 'reference.modeSkipHint',
} as const

/** Passing the paired reference page onto the work page: its colour,
 * its texts, or colour first and the texts above it, as one undo
 * step. Texts are read first (the reference project's blocks, or
 * detection and recognition on the image), each in its chosen mode,
 * with the mask brush over lettering on art. Colour is intensity
 * and keeping the work page's lines, previewed in the alignment
 * frame and generated from the linked reference when drawn or
 * exported, so the project holds only its settings. Locked blocks
 * are never touched, the work background is never rewritten, and a
 * different translation is kept unless the reference's is chosen. */
export function ReferenceTransfer({
  page,
  pageNumber,
  workSize,
  referenceIndex,
  referenceName,
  referenceImage,
  corners,
  confirmed,
  enabled,
  stored,
  storedColor,
  passMode,
  onPassMode,
  colorIntensity,
  onColorIntensity,
  colorKeepLines,
  onColorKeepLines,
  onToggleColor,
  onRemoveColor,
  history,
  onToggleStage,
  onBadges,
}: {
  page: PageId
  pageNumber: number
  workSize: [number, number]
  referenceIndex: number
  referenceName: string
  referenceImage: string | null
  corners: Corners
  confirmed: boolean
  enabled: boolean
  stored: StoredReport | undefined
  storedColor: ReferenceColor | undefined
  passMode: PassMode
  onPassMode: (mode: PassMode) => void
  colorIntensity: number
  onColorIntensity: (intensity: number) => void
  colorKeepLines: boolean
  onColorKeepLines: (keep: boolean) => void
  onToggleColor: () => void
  onRemoveColor: () => void
  history: History | undefined
  onToggleStage: () => void
  onBadges: (badges: { number: number; x: number; y: number }[]) => void
}) {
  const { t } = useTranslation()
  const story = usePageStory(page).data
  const [source, setSource] = useState<ReferenceBlocks | null>(null)
  const [modes, setModes] = useState<Record<string, TransferMode>>({})
  const [conflicts, setConflicts] = useState<Record<string, ConflictChoice>>({})
  const [brush, setBrush] = useState<Record<string, BrushStroke[]>>({})
  const [brushOpen, setBrushOpen] = useState<string | null>(null)
  const [brushErase, setBrushErase] = useState(true)
  const [brushRadius, setBrushRadius] = useState(24)
  const [busy, setBusy] = useState<'reading' | 'applying' | null>(null)
  const [report, setReport] = useState<TransferReport | null>(null)

  const layers = story?.page.layers ?? []
  const targets = walkLayers(layers)
    .filter((placed) => isBlockLayer(placed.layer))
    .map((placed) => {
      const block = placed.layer as Extract<typeof placed.layer, { kind: 'block' }>
      return {
        id: block.id,
        bounds: textBounds(block.translation ?? block.source),
        locked: isLockedLayer(placed),
        translation: plainText(block.translation),
      }
    })
  const patches = new Map<string, { id: string; visible: boolean }>()
  for (const { layer } of walkLayers(layers)) {
    if (layer.kind !== 'image') continue
    const held = layer.attributes?.reference?.block
    if (typeof held === 'string') patches.set(held, { id: layer.id, visible: layer.visible })
  }
  const mapped: Box[] = source
    ? source.blocks.map((block) =>
        mappedBounds(corners, block.bounds, [source.width, source.height], workSize),
      )
    : []
  const matched = source ? matchTransfer(mapped, targets) : []
  const modeOf = (key: string, role: ReferenceBlocks['blocks'][number]['role']) =>
    modes[key] ?? defaultTransferMode(role)
  const sharp =
    source !== null &&
    sharpnessWarning(workSize[0], source.width) &&
    source.blocks.some((block) => {
      const mode = modeOf(block.key, block.role)
      return mode === 'pixels' || mode === 'both'
    })

  // The preview over the work background carries only each text's number.
  useEffect(() => {
    onBadges(
      mapped.map((bounds, at) => ({
        number: at + 1,
        x: ((bounds[0] + bounds[2] / 2) / workSize[0]) * 100,
        y: ((bounds[1] + bounds[3] / 2) / workSize[1]) * 100,
      })),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, corners])

  const read = async () => {
    if (busy) return
    setBusy('reading')
    try {
      const blocks = await commands.readReferenceBlocks(referenceIndex)
      setSource(blocks)
      setModes({})
      setConflicts({})
      setBrush({})
      setBrushOpen(null)
      setReport(null)
    } catch (error) {
      showError(t('reference.readFailed'), formatError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const colorChoice =
    passMode === 'texts' ? null : { intensity: colorIntensity, keep_lines: colorKeepLines }
  const apply = async () => {
    if (busy || (passMode !== 'color' && !source)) return
    setBusy('applying')
    try {
      const answer = await commands.transferReferenceTexts(
        page,
        referenceIndex,
        passMode === 'color'
          ? []
          : (source?.blocks ?? []).map((block, at) => ({
              text: block.text,
              source_text: block.source_text,
              role: block.role,
              bounds: block.bounds,
              mode: modeOf(block.key, block.role),
              conflict: conflicts[block.key] ?? 'keep_mine',
              brush: brush[block.key] ?? [],
              patch_name: t('reference.patchName', { number: at + 1 }),
            })),
        colorChoice,
      )
      setReport(answer)
    } catch (error) {
      showError(t('reference.transferFailed'), formatError(error, t))
    } finally {
      setBusy(null)
    }
  }

  const shown = report ?? stored
  const colorShown = report?.color
    ? { intensity: report.color_intensity, keepLines: report.color_keep_lines }
    : storedColor
      ? { intensity: storedColor.intensity, keepLines: storedColor.keep_lines ?? true }
      : null
  const canUndo =
    history !== undefined &&
    history.current > 0 &&
    history.steps[history.current - 1] === `transfer_texts@${pageNumber}`

  return (
    <section
      aria-label={t('reference.pass')}
      className='grid gap-1.5 border-t border-border/70 pt-2'
    >
      <div className='flex flex-wrap items-center gap-1'>
        <span className='text-[11px] font-medium'>{t('reference.pass')}</span>
        <div
          className='ml-auto flex items-center gap-0.5'
          role='group'
          aria-label={t('reference.pass')}
        >
          {(
            [
              ['texts', 'reference.selectorTexts'],
              ['color', 'reference.selectorColor'],
              ['both', 'reference.selectorBoth'],
            ] as [
              PassMode,
              'reference.selectorTexts' | 'reference.selectorColor' | 'reference.selectorBoth',
            ][]
          ).map(([mode, label]) => (
            <Button
              key={mode}
              type='button'
              variant={passMode === mode ? 'secondary' : 'ghost'}
              size='xs'
              aria-pressed={passMode === mode}
              title={mode === 'texts' ? undefined : t('reference.selectorColorHint')}
              onClick={() => onPassMode(mode)}
            >
              {t(label)}
            </Button>
          ))}
        </div>
      </div>
      {passMode !== 'texts' && (
        <div className='grid gap-1'>
          <label className='flex items-center gap-2 text-[11px]'>
            {t('reference.colorIntensity')}
            <input
              type='range'
              min={0}
              max={1}
              step={0.05}
              value={colorIntensity}
              aria-label={t('reference.colorIntensity')}
              className='min-w-0 flex-1'
              onChange={(event) => onColorIntensity(Number(event.target.value))}
            />
            <span className='min-w-8 text-right tabular-nums'>
              {Math.round(colorIntensity * 100)} %
            </span>
          </label>
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant={colorKeepLines ? 'secondary' : 'ghost'}
              size='xs'
              aria-pressed={colorKeepLines}
              title={t('reference.colorKeepLinesHint')}
              onClick={() => onColorKeepLines(!colorKeepLines)}
            >
              {colorKeepLines ? <Check className='size-3' /> : null}
              {t('reference.colorKeepLines')}
            </Button>
            {storedColor && (
              <>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  aria-pressed={storedColor.visible ?? true}
                  title={t('reference.colorVisibleHint')}
                  onClick={onToggleColor}
                >
                  {(storedColor.visible ?? true) ? (
                    <Eye className='size-3' />
                  ) : (
                    <EyeOff className='size-3' />
                  )}
                  {t('reference.colorVisible')}
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  className='text-muted-foreground'
                  title={t('reference.colorRemoveHint')}
                  onClick={onRemoveColor}
                >
                  <Trash2 className='size-3' /> {t('reference.colorRemove')}
                </Button>
              </>
            )}
          </div>
          <p className='text-[9px] leading-3 text-muted-foreground'>
            {t('reference.colorPreviewHint')}
          </p>
          {passMode === 'color' && (
            <Button
              type='button'
              size='xs'
              className='justify-self-end'
              disabled={!confirmed || busy !== null}
              title={confirmed ? undefined : t('reference.needAlignment')}
              onClick={() => void apply()}
            >
              <Check className='size-3' /> {t('reference.apply')}
            </Button>
          )}
        </div>
      )}
      <div className='flex flex-wrap items-center gap-1'>
        {passMode !== 'color' && (
          <Button
            type='button'
            variant='outline'
            size='xs'
            disabled={!confirmed || busy !== null}
            title={confirmed ? undefined : t('reference.needAlignment')}
            onClick={() => void read()}
          >
            <Wand2 className='size-3' />
            {busy === 'reading' ? t('reference.reading') : t('reference.readBlocks')}
          </Button>
        )}
        <Button
          type='button'
          variant='ghost'
          size='xs'
          aria-pressed={enabled}
          disabled={!confirmed && !enabled}
          title={t('reference.stageHint')}
          onClick={onToggleStage}
        >
          {enabled ? <Check className='size-3' /> : null}
          {t('reference.transfer')} · {enabled ? t('reference.enabled') : t('reference.disabled')}
        </Button>
      </div>
      {!confirmed && (
        <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.needAlignment')}</p>
      )}
      {source && passMode !== 'color' && (
        <>
          <p className='text-[9px] leading-3 text-muted-foreground'>
            {source.from_project ? t('reference.fromProject') : t('reference.fromImage')}
          </p>
          {source.blocks.length === 0 ? (
            <p className='text-[11px] text-muted-foreground'>{t('reference.noBlocks')}</p>
          ) : (
            <>
              <div className='flex flex-wrap items-center gap-1'>
                <span className='text-[11px]' title={t('reference.pageModeHint')}>
                  {t('reference.pageMode')}
                </span>
                {MODES.map((mode) => (
                  <Button
                    key={mode}
                    type='button'
                    variant='ghost'
                    size='xs'
                    title={t(MODE_HINT[mode])}
                    onClick={() =>
                      setModes((held) => {
                        const next = { ...held }
                        source.blocks.forEach((block, at) => {
                          const target =
                            matched[at] !== null ? targets[matched[at] as number] : undefined
                          if (!target?.locked) next[block.key] = mode
                        })
                        return next
                      })
                    }
                  >
                    {t(MODE_LABEL[mode])}
                  </Button>
                ))}
              </div>
              {sharp && (
                <p className='flex items-start gap-1 text-[9px] leading-3 text-amber-600 dark:text-amber-400'>
                  <TriangleAlert className='mt-px size-3 shrink-0' /> {t('reference.sharpness')}
                </p>
              )}
              <ol className='grid max-h-72 gap-1 overflow-y-auto pr-0.5'>
                {source.blocks.map((block, at) => {
                  const target = matched[at] !== null ? targets[matched[at] as number] : undefined
                  const mode = modeOf(block.key, block.role)
                  const conflict =
                    target !== undefined &&
                    !target.locked &&
                    mode !== 'skip' &&
                    transferConflict(target.translation, block.text)
                  const patch = target ? patches.get(target.id) : undefined
                  return (
                    <li
                      key={block.key}
                      className='grid gap-0.5 rounded-md bg-foreground/[0.03] p-1.5'
                    >
                      <div className='flex items-center gap-1.5'>
                        <span className='grid size-4 shrink-0 place-items-center rounded-full bg-pink-500 text-[9px] font-medium text-white'>
                          {at + 1}
                        </span>
                        <span className='min-w-0 flex-1 truncate text-[11px]' title={block.text}>
                          {block.text}
                        </span>
                        {block.background_drag && (mode === 'pixels' || mode === 'both') && (
                          <span title={t('reference.backgroundDrag')}>
                            <TriangleAlert className='size-3 shrink-0 text-amber-500' />
                          </span>
                        )}
                        {target?.locked && (
                          <span
                            className='flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground'
                            title={t('reference.locked')}
                          >
                            <Lock className='size-3' /> {t('reference.locked')}
                          </span>
                        )}
                      </div>
                      <div className='flex items-center gap-1'>
                        <select
                          aria-label={`${at + 1} · ${t('reference.pass')}`}
                          title={t(MODE_HINT[mode])}
                          className='h-6 min-w-0 flex-1 rounded-none border-b border-border/60 bg-transparent px-1 text-[11px] leading-4 outline-none focus-visible:border-primary disabled:opacity-50'
                          value={mode}
                          disabled={target?.locked}
                          onChange={(event) =>
                            setModes((held) => ({
                              ...held,
                              [block.key]: event.target.value as TransferMode,
                            }))
                          }
                        >
                          {MODES.map((held) => (
                            <option
                              key={held}
                              value={held}
                              className='bg-[Canvas] text-[CanvasText]'
                            >
                              {t(MODE_LABEL[held])}
                            </option>
                          ))}
                        </select>
                        {(mode === 'pixels' || mode === 'both') && !target?.locked && (
                          <Button
                            type='button'
                            variant={brushOpen === block.key ? 'secondary' : 'ghost'}
                            size='icon-xs'
                            aria-label={t('reference.brush')}
                            aria-pressed={brushOpen === block.key}
                            title={t('reference.brushHint')}
                            onClick={() => setBrushOpen(brushOpen === block.key ? null : block.key)}
                          >
                            <Brush className='size-3' />
                          </Button>
                        )}
                      </div>
                      {conflict && (
                        <div className='flex flex-wrap items-center gap-1'>
                          <span className='text-[9px] text-muted-foreground'>
                            {t('reference.conflict')}
                          </span>
                          {(['keep_mine', 'use_reference'] as ConflictChoice[]).map((choice) => (
                            <Button
                              key={choice}
                              type='button'
                              variant={
                                (conflicts[block.key] ?? 'keep_mine') === choice
                                  ? 'secondary'
                                  : 'ghost'
                              }
                              size='xs'
                              aria-pressed={(conflicts[block.key] ?? 'keep_mine') === choice}
                              onClick={() =>
                                setConflicts((held) => ({ ...held, [block.key]: choice }))
                              }
                            >
                              {choice === 'keep_mine'
                                ? t('reference.keepMine')
                                : t('reference.useReference')}
                            </Button>
                          ))}
                        </div>
                      )}
                      {brushOpen === block.key && source && (
                        <MaskBrush
                          image={referenceImage}
                          bounds={block.bounds}
                          sourceSize={[source.width, source.height]}
                          strokes={brush[block.key] ?? []}
                          erase={brushErase}
                          radius={brushRadius}
                          onErase={setBrushErase}
                          onRadius={setBrushRadius}
                          onStroke={(stroke) =>
                            setBrush((held) => ({
                              ...held,
                              [block.key]: [...(held[block.key] ?? []), stroke],
                            }))
                          }
                          onUndo={() =>
                            setBrush((held) => ({
                              ...held,
                              [block.key]: (held[block.key] ?? []).slice(0, -1),
                            }))
                          }
                          onClear={() => setBrush((held) => ({ ...held, [block.key]: [] }))}
                        />
                      )}
                      {patch?.visible && target && !target.locked && (
                        <Button
                          type='button'
                          variant='ghost'
                          size='xs'
                          className='justify-self-start'
                          title={t('reference.substituteHint')}
                          onClick={() =>
                            send(
                              substitutePatch,
                              patch.id,
                              target.id,
                              target.translation.trim() ? null : block.text,
                            )
                          }
                        >
                          {t('reference.substitute')}
                        </Button>
                      )}
                    </li>
                  )
                })}
              </ol>
              <Button
                type='button'
                size='xs'
                className='justify-self-end'
                disabled={busy !== null}
                onClick={() => void apply()}
              >
                <Check className='size-3' /> {t('reference.apply')}
              </Button>
            </>
          )}
        </>
      )}
      {(shown || colorShown) && (
        <div className='grid gap-0.5 rounded-md bg-foreground/[0.03] p-1.5' aria-live='polite'>
          <p className='text-[11px] font-medium'>
            {t('reference.report')} · {referenceName}
          </p>
          {colorShown && (
            <p className='text-[9px] leading-3 text-muted-foreground'>
              {t('reference.reportColor', {
                intensity: Math.round(colorShown.intensity * 100),
              })}
              {' · '}
              {colorShown.keepLines
                ? t('reference.colorKeepLines')
                : t('reference.reportColorAsIs')}
              {storedColor && !(storedColor.visible ?? true)
                ? ` · ${t('reference.colorHidden')}`
                : ''}
            </p>
          )}
          {shown && (
            <>
              <p className='text-[9px] leading-3 text-muted-foreground'>
                {t('reference.reportConfidence', { confidence: Math.round(shown.confidence) })}
                {' · '}
                {t('reference.reportModes', {
                  editable: shown.editable,
                  pixels: shown.pixels,
                  both: shown.both,
                })}
              </p>
              <p className='text-[9px] leading-3 text-muted-foreground'>
                {t('reference.reportSkipped', { count: shown.skipped })}
                {' · '}
                {t('reference.reportLocked', { count: shown.locked })}
                {' · '}
                {t('reference.reportConflicts', { count: shown.conflicts_kept })}
                {' · '}
                {t('reference.reportPatch', { kb: Math.round(shown.patch_bytes / 1024) })}
              </p>
              {report && (
                <p className='text-[9px] leading-3 text-muted-foreground'>
                  {t('reference.reportCreated', {
                    created: report.created,
                    updated: report.updated,
                  })}
                  {report.background_warnings > 0 && (
                    <>
                      {' · '}
                      {t('reference.backgroundDrag')}
                    </>
                  )}
                </p>
              )}
            </>
          )}
          {canUndo && (
            <Button
              type='button'
              variant='ghost'
              size='xs'
              className='justify-self-start'
              onClick={() => send(commands.undo)}
            >
              <Undo2 className='size-3' /> {t('reference.undoTransfer')}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

/** The mask brush over one block's lettering as the reference page
 * shows it: dabs erase background the patch would drag along, or
 * restore lettering, before anything passes. */
function MaskBrush({
  image,
  bounds,
  sourceSize,
  strokes,
  erase,
  radius,
  onErase,
  onRadius,
  onStroke,
  onUndo,
  onClear,
}: {
  image: string | null
  bounds: Box
  sourceSize: [number, number]
  strokes: BrushStroke[]
  erase: boolean
  radius: number
  onErase: (erase: boolean) => void
  onRadius: (radius: number) => void
  onStroke: (stroke: BrushStroke) => void
  onUndo: () => void
  onClear: () => void
}) {
  const { t } = useTranslation()
  const frame = useRef<HTMLDivElement>(null)
  const painting = useRef(false)
  const last = useRef<[number, number] | null>(null)
  const dab = (event: React.PointerEvent) => {
    const element = frame.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const x = bounds[0] + ((event.clientX - rect.left) / rect.width) * bounds[2]
    const y = bounds[1] + ((event.clientY - rect.top) / rect.height) * bounds[3]
    if (last.current && Math.hypot(x - last.current[0], y - last.current[1]) < radius / 2) {
      return
    }
    last.current = [x, y]
    onStroke({ x, y, radius, erase })
  }
  const fracX = bounds[0] / sourceSize[0]
  const fracY = bounds[1] / sourceSize[1]
  const fracW = bounds[2] / sourceSize[0]
  const fracH = bounds[3] / sourceSize[1]
  return (
    <div className='grid gap-1'>
      <div className='flex flex-wrap items-center gap-1'>
        <Button
          type='button'
          variant={erase ? 'secondary' : 'ghost'}
          size='xs'
          aria-pressed={erase}
          onClick={() => onErase(true)}
        >
          {t('reference.brushErase')}
        </Button>
        <Button
          type='button'
          variant={!erase ? 'secondary' : 'ghost'}
          size='xs'
          aria-pressed={!erase}
          onClick={() => onErase(false)}
        >
          {t('reference.brushRestore')}
        </Button>
        <label className='flex min-w-0 flex-1 items-center gap-1 text-[9px] text-muted-foreground'>
          {t('reference.brushSize')}
          <input
            type='range'
            min={4}
            max={96}
            step={2}
            value={radius}
            aria-label={t('reference.brushSize')}
            className='min-w-0 flex-1'
            onChange={(event) => onRadius(Number(event.target.value))}
          />
        </label>
        <Button type='button' variant='ghost' size='xs' disabled={!strokes.length} onClick={onUndo}>
          {t('reference.brushUndo')}
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='xs'
          disabled={!strokes.length}
          onClick={onClear}
        >
          {t('reference.brushClear')}
        </Button>
      </div>
      <div
        ref={frame}
        role='img'
        aria-label={t('reference.brush')}
        className='relative w-full touch-none overflow-hidden rounded-md bg-muted select-none'
        style={{ aspectRatio: bounds[2] / Math.max(1, bounds[3]) }}
        onPointerDown={(event) => {
          painting.current = true
          last.current = null
          event.currentTarget.setPointerCapture(event.pointerId)
          dab(event)
        }}
        onPointerMove={(event) => {
          if (painting.current) dab(event)
        }}
        onPointerUp={() => {
          painting.current = false
          last.current = null
        }}
        onPointerCancel={() => {
          painting.current = false
          last.current = null
        }}
      >
        {image && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={image}
            alt=''
            draggable={false}
            className='absolute max-w-none'
            style={{
              width: `${100 / fracW}%`,
              height: `${100 / fracH}%`,
              left: `${(-fracX / fracW) * 100}%`,
              top: `${(-fracY / fracH) * 100}%`,
            }}
          />
        )}
        {strokes.map((stroke, at) => (
          <span
            key={at}
            aria-hidden
            className={cn(
              'absolute -translate-x-1/2 -translate-y-1/2 rounded-full border',
              stroke.erase
                ? 'border-red-500 bg-red-500/25'
                : 'border-emerald-500 bg-emerald-500/25',
            )}
            style={{
              left: `${((stroke.x - bounds[0]) / bounds[2]) * 100}%`,
              top: `${((stroke.y - bounds[1]) / bounds[3]) * 100}%`,
              width: `${((stroke.radius * 2) / bounds[2]) * 100}%`,
              aspectRatio: '1',
            }}
          />
        ))}
      </div>
      <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.brushHint')}</p>
    </div>
  )
}
