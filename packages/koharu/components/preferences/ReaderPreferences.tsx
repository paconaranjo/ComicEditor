'use client'

import { Contrast, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Choice } from '@/components/controls/Choice'
import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import type { ReaderBackground, ReaderDirection, ReaderPages, ReaderProfile } from '@/lib/reader'
import { useKoharuStore } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'
import { Switch } from '@koharu/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@koharu/ui/components/toggle-group'

/** Ajustes → Leer: the same settings the reader's quick controls change,
 * general or only for the open comic, with reading profiles and the
 * adaptive background. Nothing here puts anything permanent on the page. */
export function ReaderPreferences({ project }: { project: string | null }) {
  const { t } = useTranslation()
  const [scope, setScope] = useState<'general' | 'project'>('general')
  const general = useKoharuStore((state) => state.readerSettings)
  const override = useKoharuStore((state) =>
    project ? state.readerProjectSettings[project] : undefined,
  )
  const setGeneral = useKoharuStore((state) => state.setReaderSettings)
  const setProject = useKoharuStore((state) => state.setReaderProjectSettings)
  const applyProfile = useKoharuStore((state) => state.applyReaderProfile)
  const reset = useKoharuStore((state) => state.resetReaderSettings)
  const forProject = scope === 'project' && project !== null
  const settings = forProject ? { ...general, ...override } : general
  const update = (next: Parameters<typeof setGeneral>[0]) => {
    if (forProject && project) setProject(project, next)
    else setGeneral(next)
  }

  const profiles: Record<Exclude<ReaderProfile, 'custom'>, string> = {
    western: t('settings.reader.profiles.western'),
    manga: t('settings.reader.profiles.manga'),
    guided: t('settings.reader.profiles.guided'),
    strip: t('settings.reader.profiles.strip'),
  }
  const directions: Record<'auto' | ReaderDirection, string> = {
    auto: t('settings.reader.directionAuto'),
    ltr: t('reader.ltr'),
    rtl: t('reader.rtl'),
  }
  const pages: Record<ReaderPages, string> = {
    one: t('reader.pagesOne'),
    double: t('reader.pagesDouble'),
    auto: t('reader.pagesAuto'),
  }
  const backgrounds = [
    ['auto', Contrast, t('reader.backgroundAuto')],
    ['dark', Moon, t('reader.backgroundDark')],
    ['light', Sun, t('reader.backgroundLight')],
  ] as const

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    format: (value: number) => string,
    onChange: (value: number) => void,
  ) => (
    <label className='flex items-center gap-3 text-[11px] text-muted-foreground tabular-nums'>
      <input
        type='range'
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        className='h-1 min-w-0 flex-1 cursor-pointer accent-primary'
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className='w-12 text-right'>{format(value)}</span>
    </label>
  )

  return (
    <PreferencePage
      title={t('settings.reader.title')}
      description={t('settings.reader.description')}
    >
      <PreferenceSection title={t('settings.reader.scope')}>
        <PreferenceRow
          title={t('settings.reader.scope')}
          description={t('settings.reader.scopeDescription')}
        >
          <ToggleGroup
            value={[forProject ? 'project' : 'general']}
            onValueChange={([next]) => next && setScope(next as 'general' | 'project')}
            aria-label={t('settings.reader.scope')}
            className='grid w-full grid-cols-2 gap-0 rounded-xl border border-input bg-background p-0.5'
          >
            <ToggleGroupItem
              value='general'
              className='h-9 text-[10px] text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground'
            >
              {t('settings.reader.general')}
            </ToggleGroupItem>
            <ToggleGroupItem
              value='project'
              disabled={!project}
              className='h-9 text-[10px] text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground'
            >
              {t('settings.reader.thisComic')}
            </ToggleGroupItem>
          </ToggleGroup>
        </PreferenceRow>
        <PreferenceRow title={t('settings.reader.profile')}>
          <Choice
            value={settings.profile === 'custom' ? 'western' : settings.profile}
            choices={profiles}
            label={t('settings.reader.profile')}
            onChange={(profile) =>
              applyProfile(forProject ? project : null, profile as Exclude<ReaderProfile, 'custom'>)
            }
          />
        </PreferenceRow>
      </PreferenceSection>

      <PreferenceSection title={t('settings.reader.pagesSection')}>
        <PreferenceRow title={t('settings.reader.direction')}>
          <Choice
            value={settings.direction ?? 'auto'}
            choices={directions}
            label={t('settings.reader.direction')}
            onChange={(direction) =>
              update({ direction: direction === 'auto' ? null : (direction as ReaderDirection) })
            }
          />
        </PreferenceRow>
        <PreferenceRow title={t('reader.pages')}>
          <Choice
            value={settings.pages}
            choices={pages}
            label={t('reader.pages')}
            onChange={(next) => update({ pages: next as ReaderPages })}
          />
        </PreferenceRow>
      </PreferenceSection>

      <PreferenceSection title={t('settings.reader.guidedSection')}>
        <PreferenceRow title={t('reader.guided')}>
          <Switch
            aria-label={t('reader.guided')}
            checked={settings.guided}
            onCheckedChange={(guided) => update({ guided })}
          />
        </PreferenceRow>
        <PreferenceRow title={t('reader.guidedContext')}>
          <Switch
            aria-label={t('reader.guidedContext')}
            checked={settings.guidedContext}
            onCheckedChange={(guidedContext) => update({ guidedContext })}
          />
        </PreferenceRow>
        <PreferenceRow title={t('settings.reader.contextLevel')}>
          {slider(
            t('settings.reader.contextLevel'),
            Math.round(settings.guidedContextLevel * 100),
            0,
            85,
            5,
            (value) => `${value}%`,
            (value) => update({ guidedContextLevel: value / 100 }),
          )}
        </PreferenceRow>
        <PreferenceRow title={t('reader.guidedMargin')}>
          {slider(
            t('reader.guidedMargin'),
            Math.round(settings.guidedMargin * 100),
            0,
            20,
            1,
            (value) => `${value}%`,
            (value) => update({ guidedMargin: value / 100 }),
          )}
        </PreferenceRow>
        <PreferenceRow title={t('settings.reader.transition')}>
          {slider(
            t('settings.reader.transition'),
            settings.guidedTransitionMs,
            0,
            900,
            20,
            (value) => `${value} ms`,
            (guidedTransitionMs) => update({ guidedTransitionMs }),
          )}
        </PreferenceRow>
      </PreferenceSection>

      <PreferenceSection title={t('settings.reader.appearanceSection')}>
        <PreferenceRow
          title={t('reader.background')}
          description={t('settings.reader.backgroundDescription')}
        >
          <ToggleGroup
            value={[settings.background]}
            onValueChange={([next]) => next && update({ background: next as ReaderBackground })}
            aria-label={t('reader.background')}
            className='grid w-full grid-cols-3 gap-0 rounded-xl border border-input bg-background p-0.5'
          >
            {backgrounds.map(([value, Icon, label]) => (
              <ToggleGroupItem
                key={value}
                value={value}
                aria-label={label}
                title={label}
                className='h-9 gap-1.5 text-[10px] text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground'
              >
                <Icon className='size-3.5' /> {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </PreferenceRow>
        <PreferenceRow title={t('settings.reader.brightness')}>
          {slider(
            t('settings.reader.brightness'),
            settings.brightness,
            40,
            100,
            5,
            (value) => `${value}%`,
            (brightness) => update({ brightness }),
          )}
        </PreferenceRow>
        <PreferenceRow title={t('settings.reader.scrollSensitivity')}>
          {slider(
            t('settings.reader.scrollSensitivity'),
            settings.scrollSensitivity,
            0.5,
            2,
            0.1,
            (value) => `${value.toFixed(1)}×`,
            (scrollSensitivity) => update({ scrollSensitivity }),
          )}
        </PreferenceRow>
      </PreferenceSection>

      <div>
        <Button
          type='button'
          variant='outline'
          size='xs'
          className='h-7 px-2.5 text-[11px]'
          onClick={() => reset(forProject ? project : null)}
        >
          {forProject ? t('settings.reader.resetProject') : t('settings.reader.reset')}
        </Button>
      </div>
    </PreferencePage>
  )
}
