'use client'

import { Brain, Download, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cleanMemory, memoryJson, memoryRows, parseMemory, type MemoryRow } from '@/lib/memory'
import { send, useProject } from '@/lib/queries'
import { setMemory } from '@/lib/scene'
import { Button } from '@koharu/ui/components/button'

/** How many entries the panel draws at once; the filter narrows a long
 * memory to the ones being looked for. */
const SHOWN = 100

/** The series translation memory, held by the project: every settled
 * translation is recorded, a repeated line reuses its entry without the
 * model, and a near one rides along as phrasing context. Editing a field
 * saves on blur, as the story fields commit. */
export function MemoryPanel() {
  const { t } = useTranslation()
  const saved = useProject().data?.meta.memory
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [rows, setRows] = useState<MemoryRow[] | null>(null)
  const file = useRef<HTMLInputElement>(null)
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
    setRows(next)
    send(setMemory, cleanMemory(next))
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
              onClick={() => file.current?.click()}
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
              onClick={() => {
                const blob = new Blob([memoryJson(cleanMemory(shown))], {
                  type: 'application/json',
                })
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = 'memory.json'
                link.click()
                URL.revokeObjectURL(url)
              }}
            >
              <Download className='size-3' />
              {t('story.memory.export')}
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
            <input
              ref={file}
              type='file'
              accept='.json,.txt,.tsv,text/plain,application/json'
              className='hidden'
              onChange={async (event) => {
                const chosen = event.target.files?.[0]
                event.target.value = ''
                if (chosen) {
                  save([...shown, ...memoryRows(parseMemory(await chosen.text()))])
                }
              }}
            />
          </div>
          <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
            {t('story.memory.hint')}
          </p>
        </div>
      )}
    </section>
  )
}
