'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { queryClient } from '@/lib/queries'
import { commands, type ModelsConfig } from '@koharu/ipc/protocol'
import { Button } from '@koharu/ui/components/button'

const installedKey = ['installed-models'] as const
const limits = [null, 0.5, 1, 2, 5, 10, 20] as const

export function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`
}

/** Options → Models: downloaded model packages with their size, uninstall,
 * and a per-file download limit. Runtime packages are not listed. */
export function ModelsPreferences({
  value,
  onChange,
}: {
  value: ModelsConfig
  onChange: (models: ModelsConfig) => void
}) {
  const { t } = useTranslation()
  const { data } = useQuery({
    queryKey: installedKey,
    queryFn: () => commands.listInstalledModels(),
  })
  const installed = data ?? []
  const total = installed.reduce((sum, model) => sum + model.size_bytes, 0)
  const refresh = () => queryClient.invalidateQueries({ queryKey: installedKey })
  const uninstall = useMutation({
    mutationFn: (id: string) => commands.uninstallModel(id),
    onSettled: refresh,
  })

  return (
    <PreferencePage
      title={t('settings.models.title')}
      description={t('settings.models.description')}
    >
      <PreferenceSection title={t('settings.models.downloads')}>
        <PreferenceRow
          title={t('settings.models.limit')}
          description={t('settings.models.limitDescription')}
        >
          <select
            value={value.download_limit_gb ?? ''}
            onChange={(event) =>
              onChange({
                download_limit_gb: event.target.value ? Number(event.target.value) : null,
              })
            }
            className='h-9 rounded-md border border-border bg-background px-2 text-[12px] text-foreground'
            aria-label={t('settings.models.limit')}
          >
            {limits.map((limit) => (
              <option
                key={limit ?? 'none'}
                value={limit ?? ''}
                className='bg-[Canvas] text-[CanvasText]'
              >
                {limit === null ? t('settings.models.noLimit') : `${limit} GB`}
              </option>
            ))}
          </select>
        </PreferenceRow>
      </PreferenceSection>
      <PreferenceSection title={t('settings.models.installed', { size: formatBytes(total) })}>
        <div className='flex justify-end pb-2'>
          <Button type='button' size='sm' variant='outline' onClick={() => void refresh()}>
            <RefreshCw /> {t('settings.models.refresh')}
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
                  if (window.confirm(t('settings.models.uninstallConfirm', { name: model.name }))) {
                    uninstall.mutate(model.id)
                  }
                }}
              >
                <Trash2 /> {t('settings.models.uninstall')}
              </Button>
            </div>
          ))}
          {installed.length === 0 ? (
            <p className='py-4 text-[12px] text-muted-foreground'>{t('settings.models.empty')}</p>
          ) : null}
        </div>
      </PreferenceSection>
    </PreferencePage>
  )
}
