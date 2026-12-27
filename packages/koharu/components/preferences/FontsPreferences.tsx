'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { Eye, EyeOff, FolderOpen, RefreshCw, Star, Trash2, Upload } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PreferencePage, PreferenceSection } from '@/components/preferences/PreferenceFields'
import { fontSource, normalizeFontName, useFavoriteFonts, useHiddenFonts } from '@/lib/fonts'
import { fontsKey, queryClient } from '@/lib/queries'
import { commands } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'

const filters = ['all', 'system', 'catalog', 'imported', 'hidden'] as const
type Filter = (typeof filters)[number]

/** Options → Fonts: every family with where it comes from, importing
 * .ttf/.otf/.ttc into ComicEditor's own fonts folder without installing
 * them in the system, hiding the ones not wanted in the picker, and
 * deleting imported ones. System fonts are never deleted from here. */
export function FontsPreferences() {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const { data } = useQuery({ queryKey: fontsKey, queryFn: () => commands.listFonts() })
  const families = useMemo(() => data ?? [], [data])
  const { favorites, toggle } = useFavoriteFonts()
  const { hidden, toggleHidden } = useHiddenFonts()
  const refreshFonts = () => queryClient.invalidateQueries({ queryKey: fontsKey })
  const importFonts = useMutation({
    mutationFn: () => commands.importFonts(),
    onSettled: refreshFonts,
  })
  const deleteFont = useMutation({
    mutationFn: (file: string) => commands.deleteFont(file),
    onSettled: refreshFonts,
  })

  const listed = useMemo(() => {
    const needle = normalizeFontName(query)
    return families
      .filter((family) => {
        const source = fontSource(family)
        const isHidden = hidden.includes(normalizeFontName(family.name))
        if (filter === 'hidden' ? !isHidden : filter !== 'all' && source !== filter) return false
        return !needle || normalizeFontName(family.name).includes(needle)
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }, [families, query, filter, hidden])

  return (
    <PreferencePage title={t('settings.fonts.title')} description={t('settings.fonts.description')}>
      <PreferenceSection title={t('settings.fonts.title')}>
        <div className='flex flex-wrap items-center gap-2 pb-3'>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('settings.fonts.search')}
            className='w-56'
          />
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as Filter)}
            className='h-9 rounded-md border border-border bg-background px-2 text-[12px] text-foreground'
            aria-label={t('settings.fonts.filter')}
          >
            {filters.map((value) => (
              <option key={value} value={value} className='bg-[Canvas] text-[CanvasText]'>
                {t(`settings.fonts.filters.${value}`)}
              </option>
            ))}
          </select>
          <Button
            type='button'
            size='sm'
            onClick={() => importFonts.mutate()}
            disabled={importFonts.isPending}
          >
            <Upload /> {t('settings.fonts.import')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => void commands.openFontsFolder()}
          >
            <FolderOpen /> {t('settings.fonts.openFolder')}
          </Button>
          <Button type='button' size='sm' variant='outline' onClick={() => void refreshFonts()}>
            <RefreshCw /> {t('settings.fonts.refresh')}
          </Button>
        </div>
        <div className='max-h-[480px] overflow-y-auto'>
          {listed.map((family) => {
            const name = normalizeFontName(family.name)
            const source = fontSource(family)
            const isHidden = hidden.includes(name)
            const isFavorite = favorites.includes(name)
            return (
              <div
                key={name}
                className='flex items-center gap-2 border-b border-border/60 py-1.5 text-[12px]'
              >
                <button
                  type='button'
                  aria-label={t('settings.fonts.favorite')}
                  onClick={() => toggle(family.name)}
                >
                  <Star className={isFavorite ? 'size-4 fill-current' : 'size-4'} />
                </button>
                <span className='min-w-0 flex-1 truncate'>{family.name}</span>
                <span className='text-muted-foreground'>
                  {t(`settings.fonts.sources.${source}`)}
                </span>
                <span className='text-muted-foreground'>
                  {family.faces
                    .map((face) => face.weight)
                    .filter((w, i, a) => a.indexOf(w) === i)
                    .join(', ')}
                </span>
                <button
                  type='button'
                  aria-label={t('settings.fonts.hide')}
                  onClick={() => toggleHidden(family.name)}
                >
                  {isHidden ? <EyeOff className='size-4' /> : <Eye className='size-4' />}
                </button>
                {source === 'imported' && family.file ? (
                  <button
                    type='button'
                    aria-label={t('settings.fonts.delete')}
                    onClick={() => {
                      if (
                        window.confirm(t('settings.fonts.deleteConfirm', { name: family.name }))
                      ) {
                        deleteFont.mutate(family.file as string)
                      }
                    }}
                  >
                    <Trash2 className='size-4' />
                  </button>
                ) : null}
              </div>
            )
          })}
          {listed.length === 0 ? (
            <p className='py-4 text-[12px] text-muted-foreground'>{t('settings.fonts.empty')}</p>
          ) : null}
        </div>
      </PreferenceSection>
    </PreferencePage>
  )
}
