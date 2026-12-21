'use client'

import { Brain, Download, Trash2, Upload } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { findLayer, isBlockLayer, isLockedLayer, numbering, plainText } from '@/lib/document'
import {
  cleanMemory,
  memoryEdits,
  memoryJson,
  memoryRows,
  mergeMemory,
  parseMemory,
  transcriptJson,
  type TranscriptEntry,
  type MemoryBlock,
  type MemoryRow,
} from '@/lib/memory'
import { pageStoryQuery, queryClient, send, useProject } from '@/lib/queries'
import { importMemory, setMemory } from '@/lib/scene'
import { commands, type PageSummary } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

/** How many entries the panel draws at once; the filter narrows a long
 * memory to the ones being looked for. */
const SHOWN = 100

/** The series translation memory, held by the project: every settled
 * translation is recorded, a repeated line reuses its entry without the
 * model, and a near one rides along as phrasing context. Editing a field
 * saves on blur, as the story fields commit. */
export function MemoryPanel({ pages }: { pages: PageSummary[] }) {
  const { t } = useTranslation()
  const saved = useProject().data?.meta.memory
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [rows, setRows] = useState<MemoryRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [applied, setApplied] = useState<number | null>(null)
  const shown = rows ?? memoryRows(saved)
  const needle = filter.trim().toLocaleLowerCase()
  const matching = shown
    .map((row, at) => ({ row, at }))
    .filter(
      ({ row }) =>
        !needle ||
        row.source.toLocaleLowerCase().includes(needle) ||
        row.target.toLocaleLowerCase().includes(needle),
    )

  const save = (next: MemoryRow[]) => {
    // The panel shows what was saved, one entry per source, not the rows
    // as they were handed over with an imported duplicate still among them.
    const cleaned = cleanMemory(next)
    setRows(memoryRows(cleaned))
    send(setMemory, cleaned)
  }

  /** Importing replaces the entry each imported source matches and
   * rewrites the unlocked balloons holding that source, in one undo
   * step. The file is picked natively, starting where the last export
   * or import left off. */
  const importFile = async () => {
    setBusy(true)
    setApplied(null)
    try {
      const text = await commands.openTextFile()
      if (text === null) return
      const imported = parseMemory(text)
      if (!imported.length) {
        setApplied(0)
        return
      }
      const blocks: MemoryBlock[] = []
      for (const page of pages) {
        const data = await queryClient.fetchQuery(pageStoryQuery(page.id))
        for (const id of data.story) {
          const placed = findLayer(data.page.layers, id)
          if (!placed || !isBlockLayer(placed.layer)) continue
          blocks.push({
            layer: id,
            source: plainText(placed.layer.source),
            translation: plainText(placed.layer.translation),
            locked: isLockedLayer(placed),
          })
        }
      }
      const edits = memoryEdits(imported, blocks)
      const merged = mergeMemory(shown, imported)
      setRows(memoryRows(merged))
      send(importMemory, merged, edits)
      setApplied(edits.length)
    } finally {
      setBusy(false)
    }
  }
  /** The whole volume as a transcript: every balloon in reading order
   * with its page-panel-balloon-text number, the OCR as source and the
   * reviewed text as target (the source itself until it is reviewed),
   * for building a series glossary outside the app. */
  const exportTranscript = async () => {
    setBusy(true)
    try {
      const entries: TranscriptEntry[] = []
      for (const [index, page] of pages.entries()) {
        const data = await queryClient.fetchQuery(pageStoryQuery(page.id))
        const numbers = numbering(data.page.layers)
        for (const id of data.story) {
          const placed = findLayer(data.page.layers, id)
          if (!placed || !isBlockLayer(placed.layer)) continue
          const source = plainText(placed.layer.source).trim()
          if (!source) continue
          const target = plainText(placed.layer.translation).trim() || source
          entries.push({ num: `${index + 1}-${numbers.get(id) ?? '?'}`, source, target })
        }
      }
      await commands.saveTextFile('transcripcion.json', transcriptJson(entries))
    } finally {
      setBusy(false)
    }
  }
  const edit = (at: number, patch: Partial<MemoryRow>) =>
    setRows(shown.map((row, index) => (index === at ? { ...row, ...patch } : row)))
  const commit = () => save(shown)

  const field =
    'h-6 min-w-0 flex-1 rounded-md bg-background px-1.5 text-[11px] leading-4 outline-none focus-visible:ring-1 focus-visible:ring-ring'
  return (
    <section className='border-b border-border/60 px-2 py-1.5'>
      <Button
        type='button'
        variant='ghost'
        size='xs'
        aria-expanded={open}
        className='h-5 px-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground'
        onClick={() => setOpen(!open)}
      >
        <Brain className='size-3' />
        {t('story.memory.title')}
        {shown.length > 0 && <span className='tabular-nums'>({shown.length})</span>}
      </Button>
      {open && (
        <div className='grid gap-1 pt-1'>
          {shown.length === 0 && (
            <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
              {t('story.memory.empty')}
            </p>
          )}
          {shown.length > 0 && (
            <input
              aria-label={t('story.memory.filter')}
              placeholder={t('story.memory.filter')}
              className={field}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          {matching.slice(0, SHOWN).map(({ row, at }) => (
            <div key={at} className='flex items-center gap-1'>
              <input
                aria-label={t('story.memory.source')}
                placeholder={t('story.memory.source')}
                className={field}
                value={row.source}
                onChange={(event) => edit(at, { source: event.target.value })}
                onBlur={commit}
              />
              <input
                aria-label={t('story.memory.target')}
                placeholder={t('story.memory.target')}
                className={field}
                value={row.target}
                onChange={(event) => edit(at, { target: event.target.value })}
                onBlur={commit}
              />
              <Button
                type='button'
                variant='ghost'
                size='icon-xs'
                aria-label={t('story.memory.remove')}
                className='size-5 shrink-0 text-muted-foreground'
                onClick={() => save(shown.filter((_, index) => index !== at))}
              >
                <Trash2 className='size-3' />
              </Button>
            </div>
          ))}
          {matching.length > SHOWN && (
            <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
              {t('story.memory.more', { count: matching.length - SHOWN })}
            </p>
          )}
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={busy}
              onClick={() => void importFile()}
            >
              <Upload className='size-3' />
              {t('story.memory.import')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={shown.length === 0}
              onClick={() =>
                void commands.saveTextFile('memory.json', memoryJson(cleanMemory(shown)))
              }
            >
              <Download className='size-3' />
              {t('story.memory.export')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={busy || pages.length === 0}
              onClick={() => void exportTranscript()}
            >
              <Download className='size-3' />
              {t('story.memory.exportTranscript')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={shown.length === 0}
              onClick={() => save([])}
            >
              <Trash2 className='size-3' />
              {t('story.memory.clear')}
            </Button>
          </div>
          {applied !== null && (
            <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
              {t('story.memory.imported', { count: applied })}
            </p>
          )}
          <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
            {t('story.memory.hint')}
          </p>
        </div>
      )}
    </section>
  )
}
