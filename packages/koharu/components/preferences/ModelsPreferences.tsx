'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { chooseDictionaryVariant } from '@/lib/dictionaries'
import { queryClient } from '@/lib/queries'
import type { SpellLanguage } from '@/lib/search'
import { useKoharuStore } from '@/lib/store'
import { commands, type ModelsConfig } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

const installedKey = ['installed-models'] as const
const variantsKey = ['dictionary-variants'] as const
const limits = [null, 0.5, 1, 2, 5, 10, 20] as const

export function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`
}

const languageNames = {
  en: 'settings.resources.english',
  es: 'settings.resources.spanish',
  fr: 'settings.resources.french',
} as const satisfies Record<SpellLanguage, string>

/** A variant's name in the interface's language: the country it belongs
 * to, or the neutral label for the region-free Spanish dictionary. */
function variantLabel(id: string, locale: string, neutral: string): string {
  if (id === 'ANY') return neutral
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(id) ?? id
  } catch {
    return id
  }
}

/** Options → Resources: downloaded model and dictionary packages with
 * their size and uninstall, the dictionary variant each spelling
 * language uses, and a per-file download limit. Runtime packages are
 * not listed. */
export function ModelsPreferences({
  value,
  onChange,
}: {
  value: ModelsConfig
  onChange: (models: ModelsConfig) => void
}) {
  const { t, i18n } = useTranslation()
  const { data } = useQuery({
    queryKey: installedKey,
    queryFn: () => commands.listInstalledModels(),
  })
  const { data: dictionaryVariants } = useQuery({
    queryKey: variantsKey,
    queryFn: () => commands.listDictionaryVariants(),
  })
  const chosen = useKoharuStore((state) => state.dictionaryVariants)
  const installed = data ?? []
  const total = installed.reduce((sum, model) => sum + model.size_bytes, 0)
  const refresh = () => queryClient.invalidateQueries({ queryKey: installedKey })
  const uninstall = useMutation({
    mutationFn: (id: string) => commands.uninstallModel(id),
    onSettled: refresh,
  })
  const choosable = (dictionaryVariants ?? []).filter((entry) => entry.variants.length > 1)

  return (
    <PreferencePage
      title={t('settings.resources.title')}
      description={t('settings.resources.description')}
    >
      <PreferenceSection title={t('settings.resources.downloads')}>
        <PreferenceRow
          title={t('settings.resources.limit')}
          description={t('settings.resources.limitDescription')}
        >
          <select
            value={value.download_limit_gb ?? ''}
            onChange={(event) =>
              onChange({
                download_limit_gb: event.target.value ? Number(event.target.value) : null,
              })
            }
            className='h-9 rounded-md border border-border bg-background px-2 text-[12px] text-foreground'
            aria-label={t('settings.resources.limit')}
          >
            {limits.map((limit) => (
              <option
                key={limit ?? 'none'}
                value={limit ?? ''}
                className='bg-[Canvas] text-[CanvasText]'
              >
                {limit === null ? t('settings.resources.noLimit') : `${limit} GB`}
              </option>
            ))}
          </select>
        </PreferenceRow>
      </PreferenceSection>
      {choosable.length > 0 ? (
        <PreferenceSection title={t('settings.resources.dictionaries')}>
          <p className='pb-2 text-[12px] text-muted-foreground'>
            {t('settings.resources.dictionaryDescription')}
          </p>
          {choosable.map((entry) => {
            const language = entry.language as SpellLanguage
            const current = chosen[language] ?? entry.variants[0] ?? ''
            return (
              <PreferenceRow
                key={entry.language}
                title={t(languageNames[language])}
              >
                <select
                  value={current}
                  onChange={(event) => {
                    void chooseDictionaryVariant(language, event.target.value).then(refresh)
                  }}
                  className='h-9 rounded-md border border-border bg-background px-2 text-[12px] text-foreground'
                  aria-label={t(languageNames[language])}
                >
                  {entry.variants.map((id) => (
                    <option key={id} value={id} className='bg-[Canvas] text-[CanvasText]'>
                      {variantLabel(id, i18n.language, t('settings.resources.neutral'))}
                    </option>
                  ))}
                </select>
              </PreferenceRow>
            )
          })}
        </PreferenceSection>
      ) : null}
      <PreferenceSection title={t('settings.resources.installed', { size: formatBytes(total) })}>
        <div className='flex justify-end pb-2'>
          <Button type='button' size='sm' variant='outline' onClick={() => void refresh()}>
            <RefreshCw /> {t('settings.resources.refresh')}
          </Button>
        </div>
        <div className='max-h-[480px] overflow-y-auto'>
          {installed.map((model) => (
            <div
              key={model.id}
              className='flex items-center gap-3 border-b border-border/60 py-2 text-[12px]'
            >
              <span className='min-w-0 flex-1 truncate'>{model.name}</span>
              <span className='text-muted-foreground'>{formatBytes(model.size_bytes)}</span>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={uninstall.isPending}
                onClick={() => {
                  if (
                    window.confirm(t('settings.resources.uninstallConfirm', { name: model.name }))
                  ) {
                    uninstall.mutate(model.id)
                  }
                }}
              >
                <Trash2 /> {t('settings.resources.uninstall')}
              </Button>
            </div>
          ))}
          {installed.length === 0 ? (
            <p className='py-4 text-[12px] text-muted-foreground'>
              {t('settings.resources.empty')}
            </p>
          ) : null}
        </div>
      </PreferenceSection>
    </PreferencePage>
  )
}
