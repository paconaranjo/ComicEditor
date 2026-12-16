'use client'

import { BookOpen, Download, Plus, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  cleanGlossary,
  glossaryJson,
  glossaryRows,
  parseGlossary,
  type GlossaryRow,
} from '@/lib/glossary'
import { send, useProject } from '@/lib/queries'
import { setGlossary } from '@/lib/scene'
import { Button } from '@koharu/ui/components/button'

/** The series glossary, held by the project: a term is always translated as
 * its target, a protected one kept exactly as written, on every page.
 * Editing a field saves on blur, as the story fields commit. */
export function GlossaryPanel() {
  const { t } = useTranslation()
  const saved = useProject().data?.meta.glossary
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<GlossaryRow[] | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const shown = rows ?? glossaryRows(saved)

  const save = (next: GlossaryRow[]) => {
    setRows(next)
    send(setGlossary, cleanGlossary(next))
  }
  const edit = (at: number, patch: Partial<GlossaryRow>) =>
    setRows(shown.map((row, index) => (index === at ? { ...row, ...patch } : row)))
  const commit = () => save(shown)

  const field =
    'h-6 min-w-0 flex-1 rounded-md bg-background px-1.5 text-[11px] leading-4 outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50'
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
        <BookOpen className='size-3' />
        {t('story.glossary.title')}
        {shown.length > 0 && <span className='tabular-nums'>({shown.length})</span>}
      </Button>
      {open && (
        <div className='grid gap-1 pt-1'>
          {shown.length === 0 && (
            <p className='px-1 text-[10px] leading-4 text-muted-foreground'>
              {t('story.glossary.empty')}
            </p>
          )}
          {shown.map((row, at) => (
            <div key={at} className='flex items-center gap-1'>
              <input
                aria-label={t('story.glossary.source')}
                placeholder={t('story.glossary.source')}
                className={field}
                value={row.source}
                onChange={(event) => edit(at, { source: event.target.value })}
                onBlur={commit}
              />
              <input
                aria-label={t('story.glossary.target')}
                placeholder={t('story.glossary.target')}
                className={field}
                value={row.target}
                disabled={row.protected}
                onChange={(event) => edit(at, { target: event.target.value })}
                onBlur={commit}
              />
              <label
                className='flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground'
                title={t('story.glossary.protected')}
              >
                <input
                  type='checkbox'
                  aria-label={t('story.glossary.protected')}
                  checked={row.protected}
                  onChange={(event) =>
                    save(
                      shown.map((each, index) =>
                        index === at ? { ...each, protected: event.target.checked } : each,
                      ),
                    )
                  }
                />
                {t('story.glossary.protected')}
              </label>
              <Button
                type='button'
                variant='ghost'
                size='icon-xs'
                aria-label={t('story.glossary.remove')}
                className='size-5 shrink-0 text-muted-foreground'
                onClick={() => save(shown.filter((_, index) => index !== at))}
              >
                <Trash2 className='size-3' />
              </Button>
            </div>
          ))}
          <div className='flex flex-wrap items-center gap-1'>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              onClick={() => setRows([...shown, { source: '', target: '', protected: false }])}
            >
              <Plus className='size-3' />
              {t('story.glossary.add')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              onClick={() => file.current?.click()}
            >
              <Upload className='size-3' />
              {t('story.glossary.import')}
            </Button>
            <Button
              type='button'
              variant='outline'
              size='xs'
              className='h-5 px-1.5 text-[10px]'
              disabled={shown.length === 0}
              onClick={() => {
                const blob = new Blob([glossaryJson(cleanGlossary(shown))], {
                  type: 'application/json',
                })
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = 'glossary.json'
                link.click()
                URL.revokeObjectURL(url)
              }}
            >
              <Download className='size-3' />
              {t('story.glossary.export')}
            </Button>
            <input
              ref={file}
              type='file'
              accept='.json,.txt,.tsv,text/plain,application/json'
              className='hidden'
              onChange={async (event) => {
                const chosen = event.target.files?.[0]
                event.target.value = ''
                if (chosen) save(glossaryRows(parseGlossary(await chosen.text())))
              }}
            />
          </div>
          <p className='px-1 text-[9px] leading-3 text-muted-foreground'>
            {t('story.glossary.hint')}
          </p>
        </div>
      )}
    </section>
  )
}
