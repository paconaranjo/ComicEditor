'use client'

import { Check, Layers, Undo2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatError } from '@/lib/errors'
import { send, showError } from '@/lib/queries'
import {
  type BatchCandidate,
  type PassMode,
  batchReady,
  batchSummary,
  defaultTransferMode,
  pairPages,
} from '@/lib/reference'
import {
  commands,
  type BatchPageChoice,
  type BatchTransferReport,
  type History,
  type PageId,
  type Reference,
} from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

const LEVEL_CLASS = {
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-red-500',
} as const

/** Passing every aligned pair in project order, in the selector's
 * mode: texts, colour, or colour first and texts above it. Green
 * pages pass, amber only when included after review, red stays
 * out. Each page's texts are read first — progress and cancelling
 * live there, before anything is applied — then the batch passes
 * as one undo step. Locked blocks are never touched and a
 * differing translation is kept, as page by page; a page where
 * everything the mode would pass already has is left alone, and
 * one whose texts already passed takes only its colour. */
export function ReferenceBatch({
  pages,
  reference,
  history,
  passMode,
  colorIntensity,
  colorKeepLines,
}: {
  pages: { id: PageId }[]
  reference: Reference
  history: History | undefined
  passMode: PassMode
  colorIntensity: number
  colorKeepLines: boolean
}) {
  const { t } = useTranslation()
  const [includeAmber, setIncludeAmber] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'reading' | 'applying'>('idle')
  const [progress, setProgress] = useState(0)
  const [report, setReport] = useState<BatchTransferReport | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const cancel = useRef(false)

  const offset = reference.offset ?? 0
  const candidates: BatchCandidate[] = pairPages(pages.length, reference.pages, offset).map(
    (row) => {
      const page = pages[row.work]
      const alignment = reference.alignments?.find(
        (held) => held.page === page?.id && held.reference === row.reference,
      )
      return {
        work: row.work,
        reference: row.reference,
        confidence: alignment?.confidence ?? null,
        passed: Boolean(
          reference.transfers?.some(
            (held) => held.page === page?.id && held.reference === row.reference,
          ),
        ),
        colorPassed: Boolean(
          reference.colors?.some(
            (held) =>
              held.page === page?.id && held.reference === row.reference && (held.visible ?? true),
          ),
        ),
      }
    },
  )
  const summary = batchSummary(candidates, passMode)
  const ready = batchReady(candidates, includeAmber, passMode)
  const busy = phase !== 'idle'
  const canUndo =
    history !== undefined &&
    history.current > 0 &&
    history.steps[history.current - 1] === 'transfer_batch'

  const run = async () => {
    if (busy || ready.length === 0) return
    cancel.current = false
    setCancelled(false)
    setReport(null)
    setProgress(0)
    setPhase('reading')
    const batch: BatchPageChoice[] = []
    for (const candidate of ready) {
      if (cancel.current) {
        setPhase('idle')
        setCancelled(true)
        return
      }
      const index = candidate.work + offset
      if (passMode === 'color' || candidate.passed) {
        // Colour alone, or colour for a page whose texts already
        // passed: nothing to read.
        batch.push({ page: pages[candidate.work].id, index, choices: [] })
        setProgress(batch.length)
        continue
      }
      try {
        const source = await commands.readReferenceBlocks(index)
        batch.push({
          page: pages[candidate.work].id,
          index,
          choices: source.blocks.map((block, at) => ({
            key: block.key,
            text: block.text,
            source_text: block.source_text,
            role: block.role,
            bounds: block.bounds,
            mode: defaultTransferMode(block.role),
            conflict: 'keep_mine' as const,
            brush: [],
            patch_name: t('reference.patchName', { number: at + 1 }),
          })),
        })
      } catch (error) {
        // Nothing has been applied yet, so stopping here — a failed
        // reading, or the reading itself stopped — leaves every page
        // as it was.
        setPhase('idle')
        const detail = error instanceof Error ? error.message : String(error)
        if (/stopped|cancelled|canceled/i.test(detail)) {
          setCancelled(true)
        } else {
          showError(
            t('reference.batchReadFailed', { number: candidate.work + 1 }),
            formatError(error, t),
          )
        }
        return
      }
      setProgress(batch.length)
    }
    if (cancel.current) {
      setPhase('idle')
      setCancelled(true)
      return
    }
    setPhase('applying')
    try {
      setReport(
        await commands.transferReferenceBatch(
          batch,
          includeAmber,
          passMode === 'texts' ? null : { intensity: colorIntensity, keep_lines: colorKeepLines },
        ),
      )
    } catch (error) {
      showError(t('reference.batchFailed'), formatError(error, t))
    } finally {
      setPhase('idle')
    }
  }

  return (
    <section
      aria-label={t('reference.batch')}
      className='grid gap-1.5 border-t border-border/70 pt-2'
    >
      <div className='flex flex-wrap items-center gap-1'>
        <span className='flex items-center gap-1 text-[11px] font-medium'>
          <Layers className='size-3' /> {t('reference.batch')}
        </span>
        <Button
          type='button'
          size='xs'
          className='ml-auto'
          disabled={busy || ready.length === 0}
          title={ready.length === 0 ? t('reference.batchNone') : t('reference.batchHint')}
          onClick={() => void run()}
        >
          <Check className='size-3' /> {t('reference.batchApply', { count: ready.length })}
        </Button>
      </div>
      <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.batchHint')}</p>
      {passMode !== 'texts' && (
        <p className='text-[9px] leading-3 text-muted-foreground'>
          {t('reference.batchColorHint', { intensity: Math.round(colorIntensity * 100) })}
        </p>
      )}
      <p className='flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]' aria-live='polite'>
        {(['green', 'amber', 'red'] as const).map((level) => (
          <span key={level} className='flex items-center gap-1'>
            <span aria-hidden className={cn('size-2 rounded-full', LEVEL_CLASS[level])} />
            {t(`reference.batchSummary.${level}`, { count: summary[level] })}
          </span>
        ))}
      </p>
      <p className='text-[9px] leading-3 text-muted-foreground'>
        {t('reference.batchExcluded', {
          unpaired: summary.unpaired,
          unaligned: summary.unaligned,
          passed: summary.passed,
        })}
      </p>
      <Button
        type='button'
        variant={includeAmber ? 'secondary' : 'ghost'}
        size='xs'
        className='justify-self-start'
        aria-pressed={includeAmber}
        disabled={busy || summary.amber === 0}
        title={t('reference.batchIncludeAmberHint')}
        onClick={() => setIncludeAmber((held) => !held)}
      >
        {includeAmber ? <Check className='size-3' /> : null}
        {t('reference.batchIncludeAmber')}
      </Button>
      {busy && (
        <div className='flex items-center gap-2' aria-live='polite'>
          <progress
            className='h-1 min-w-0 flex-1 appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary'
            value={phase === 'applying' ? ready.length : progress}
            max={ready.length}
            aria-label={t('reference.batch')}
          />
          <span className='text-[11px] tabular-nums'>
            {phase === 'applying'
              ? t('reference.batchApplying')
              : t('reference.batchReading', { done: progress, total: ready.length })}
          </span>
          {phase === 'reading' && (
            <Button
              type='button'
              variant='ghost'
              size='xs'
              title={t('reference.batchCancelHint')}
              onClick={() => {
                cancel.current = true
              }}
            >
              <X className='size-3' /> {t('reference.batchCancel')}
            </Button>
          )}
        </div>
      )}
      {cancelled && !busy && (
        <p className='text-[11px] text-muted-foreground' aria-live='polite'>
          {t('reference.batchCancelled')}
        </p>
      )}
      {report && !busy && (
        <div className='grid gap-0.5 rounded-md bg-foreground/[0.03] p-1.5' aria-live='polite'>
          <p className='text-[11px] font-medium'>{t('reference.batchReport')}</p>
          <p className='text-[9px] leading-3 text-muted-foreground'>
            {t('reference.batchReportPages', {
              passed: report.passed_pages,
              total: report.pages.length,
            })}
            {' · '}
            {t('reference.reportModes', {
              editable: report.editable,
              pixels: report.pixels,
              both: report.both,
            })}
            {' · '}
            {t('reference.reportCreated', { created: report.created, updated: report.updated })}
            {report.color_pages > 0 && (
              <>
                {' · '}
                {t('reference.batchReportColor', { count: report.color_pages })}
              </>
            )}
          </p>
          <p className='text-[9px] leading-3 text-muted-foreground'>
            {t('reference.reportSkipped', { count: report.skipped })}
            {' · '}
            {t('reference.reportLocked', { count: report.locked })}
            {' · '}
            {t('reference.reportConflicts', { count: report.conflicts_kept })}
            {' · '}
            {t('reference.reportPatch', { kb: Math.round(report.patch_bytes / 1024) })}
          </p>
          <p className='text-[9px] leading-3 text-muted-foreground'>
            {t('reference.batchReportExcluded', {
              amber: includeAmber ? 0 : report.amber,
              red: report.red,
              unpaired: report.unpaired,
              unaligned: report.unaligned,
              passed: report.already_passed,
            })}
            {report.sharpness_warning && (
              <>
                {' · '}
                {t('reference.sharpness')}
              </>
            )}
            {report.background_warnings > 0 && (
              <>
                {' · '}
                {t('reference.backgroundDrag')}
              </>
            )}
          </p>
          {canUndo && (
            <Button
              type='button'
              variant='ghost'
              size='xs'
              className='justify-self-start'
              onClick={() => send(commands.undo)}
            >
              <Undo2 className='size-3' /> {t('reference.batchUndo')}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
