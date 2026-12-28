'use client'

import { FileArchive, FolderOpen, Link2, Minus, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { send, useProject } from '@/lib/queries'
import { pairPages, unpairedReference } from '@/lib/reference'
import { setReference } from '@/lib/scene'
import { useKoharuStore } from '@/lib/store'
import { commands, type Reference } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

/** The linked reference edition the transfer stage reads from: pick one,
 * pair its pages with the project's by order, and shift the pairing when
 * one edition carries an extra cover. The reference stays where it
 * lives; the project holds only its path and page names. Alignment and
 * the transfer itself land in later steps, so the stage stays off. */
export function ReferencePanel() {
  const { t } = useTranslation()
  const project = useProject().data
  const reference = project?.meta.reference ?? null
  const pages = project?.pages ?? []
  const setReferenceOpen = useKoharuStore((state) => state.setReferenceOpen)
  const showPanel = useKoharuStore((state) => state.showPanel)

  const pick = async (folder: boolean) => {
    const source = await commands.pickReference(folder)
    if (!source) return
    const next: Reference = {
      source: source.path,
      fingerprint: source.fingerprint,
      pages: source.pages,
      offset: 0,
      enabled: false,
    }
    send(setReference, next)
  }

  if (!reference) {
    return (
      <div className='grid gap-2 overflow-y-auto p-3'>
        <p className='text-[11px] leading-4 text-muted-foreground'>{t('reference.empty')}</p>
        <div className='flex flex-wrap gap-1'>
          <Button type='button' variant='outline' size='xs' onClick={() => void pick(false)}>
            <FileArchive className='size-3' /> {t('reference.pickFile')}
          </Button>
          <Button type='button' variant='outline' size='xs' onClick={() => void pick(true)}>
            <FolderOpen className='size-3' /> {t('reference.pickFolder')}
          </Button>
        </div>
        <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.linked')}</p>
      </div>
    )
  }

  const rows = pairPages(pages.length, reference.pages, reference.offset ?? 0)
  const paired = rows.filter((row) => row.reference !== null).length
  const name = reference.source.replaceAll('\\', '/').split('/').at(-1) || reference.source
  const shift = (by: number) =>
    send(setReference, { ...reference, offset: (reference.offset ?? 0) + by })
  const remove = () => {
    send(setReference, null)
    setReferenceOpen(false)
    showPanel('story')
  }

  return (
    <div className='grid min-h-0 gap-2 overflow-y-auto p-3'>
      <div className='grid gap-0.5'>
        <p
          className='flex items-center gap-1 truncate text-[11px] font-medium'
          title={reference.source}
        >
          <Link2 className='size-3 shrink-0' /> {name}
        </p>
        <p className='text-[9px] leading-3 text-muted-foreground'>
          {t('reference.summary', {
            paired,
            total: pages.length,
            unpaired: unpairedReference(pages.length, reference.pages, reference.offset ?? 0),
          })}
        </p>
      </div>
      <div className='flex items-center gap-1'>
        <span className='text-[11px]'>{t('reference.offset')}</span>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.offsetLess')}
          onClick={() => shift(-1)}
        >
          <Minus className='size-3' />
        </Button>
        <span className='min-w-6 text-center text-[11px] tabular-nums'>
          {reference.offset ?? 0}
        </span>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.offsetMore')}
          onClick={() => shift(1)}
        >
          <Plus className='size-3' />
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          aria-label={t('reference.remove')}
          className='ml-auto text-muted-foreground'
          onClick={remove}
        >
          <Trash2 className='size-3' />
        </Button>
      </div>
      <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.offsetHint')}</p>
      <ol className='grid gap-0.5'>
        {rows.map((row) => (
          <li
            key={row.work}
            className='flex items-center gap-2 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-primary/10'
          >
            <span className='shrink-0 text-muted-foreground tabular-nums'>
              {t('reference.workPage', { number: row.work + 1 })}
            </span>
            <span className={row.reference ? 'min-w-0 truncate' : 'text-muted-foreground italic'}>
              {row.reference ?? t('reference.noPair')}
            </span>
          </li>
        ))}
      </ol>
      <p className='text-[9px] leading-3 text-muted-foreground'>{t('reference.stageOff')}</p>
    </div>
  )
}
