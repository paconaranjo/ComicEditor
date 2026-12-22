'use client'

import {
  ArrowLeft,
  Cpu,
  Gpu,
  Keyboard,
  KeyRound,
  Library,
  Boxes,
  Monitor,
  Moon,
  Palette,
  PanelsTopLeft,
  Pencil,
  Sun,
  Type,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Choice } from '@/components/controls/Choice'
import { ColorWell } from '@/components/controls/ColorWell'
import { FontsPreferences } from '@/components/preferences/FontsPreferences'
import { GalleryPreferences } from '@/components/preferences/GalleryPreferences'
import { HardwarePreferences } from '@/components/preferences/HardwarePreferences'
import { KeyboardPreferences } from '@/components/preferences/KeyboardPreferences'
import { ModelsPreferences } from '@/components/preferences/ModelsPreferences'
import { PhotoshopPreferences } from '@/components/preferences/PhotoshopPreferences'
import { PipelinePreferences } from '@/components/preferences/PipelinePreferences'
import {
  NumberField,
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { ProviderPreferences } from '@/components/preferences/ProviderPreferences'
import { TypesettingPreferences } from '@/components/preferences/TypesettingPreferences'
import { nativeNames } from '@/lib/i18n'
import { labelDefs, labelGroups } from '@/lib/labels'
import {
  modelsKey,
  preferencesKey,
  queryClient,
  refresh,
  useEditPreferences,
  useModels,
  usePreferences,
} from '@/lib/queries'
import { reportsConfigured } from '@/lib/sentry'
import { useKoharuStore, type CanvasColor } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { Switch } from '@koharu/ui/components/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@koharu/ui/components/tabs'
import { ToggleGroup, ToggleGroupItem } from '@koharu/ui/components/toggle-group'

const tabs = [
  ['appearance', Palette],
  ['canvas', Pencil],
  ['keyboard', Keyboard],
  ['hardware', Gpu],
  ['pipeline', Cpu],
  ['providers', KeyRound],
  ['typesetting', Type],
  ['fonts', Type],
  ['models', Boxes],
  ['gallery', Library],
  ['photoshop', PanelsTopLeft],
] as const

export function SettingsPage() {
  const { t } = useTranslation()
  const setOpen = useKoharuStore((state) => state.setSettingsOpen)
  const tab = useKoharuStore((state) => state.settingsTab)
  const preferences = usePreferences().data
  const models = useModels().data ?? []
  const { edit, flush } = useEditPreferences()

  // What the file holds as the page opens, which a save under way would answer itself.
  useEffect(() => {
    void refresh(modelsKey)
    if (!queryClient.isMutating({ mutationKey: preferencesKey })) void refresh(preferencesKey)
  }, [])

  return (
    <Tabs
      defaultValue={tab}
      orientation='vertical'
      className='settings-page min-h-0 flex-1 gap-0 bg-[var(--surface-sidebar)] text-foreground'
    >
      <nav className='flex w-64 shrink-0 flex-col px-3 py-4'>
        <Button
          type='button'
          variant='ghost'
          className='mb-5 h-9 justify-start gap-2 rounded-lg px-2 text-[12px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
          onClick={() => {
            flush()
            setOpen(false)
          }}
        >
          <ArrowLeft className='size-4' /> {t('settings.backToEditor')}
        </Button>
        <p className='mb-2 px-2 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase'>
          {t('settings.title')}
        </p>
        <TabsList className='w-full gap-1 bg-transparent p-0'>
          {tabs.map(([id, Icon]) => (
            <TabsTrigger
              key={id}
              value={id}
              className='h-10 flex-none gap-3 rounded-lg px-3 text-[12px] font-normal text-muted-foreground hover:bg-foreground/[0.06] data-active:bg-accent data-active:text-accent-foreground group-data-[variant=default]/tabs-list:data-active:shadow-none data-active:hover:bg-accent data-active:hover:text-accent-foreground dark:data-active:border-transparent dark:data-active:bg-accent dark:data-active:text-accent-foreground'
            >
              <Icon /> {t(`settings.tabs.${id}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </nav>
      <main className='relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden rounded-tl-2xl bg-[var(--surface-canvas)] shadow-[var(--shadow-content)]'>
        <header className='flex h-14 shrink-0 items-center border-b border-border/80 px-8'>
          <h1 className='text-[13px] font-semibold tracking-[-0.02em]'>{t('settings.title')}</h1>
        </header>
        <ScrollArea className='min-h-0 flex-1'>
          <div className='mx-auto w-full max-w-4xl px-10 py-10'>
            <TabsContent value='appearance'>
              {preferences ? (
                <AppearancePreferences
                  value={preferences.storage}
                  privacy={preferences.privacy}
                  onChange={(storage) => edit({ ...preferences, storage })}
                  onPrivacyChange={(privacy) => edit({ ...preferences, privacy })}
                />
              ) : (
                <LoadingPreferences />
              )}
            </TabsContent>
            <TabsContent value='canvas'>
              <CanvasPreferences />
            </TabsContent>
            <TabsContent value='keyboard'>
              <KeyboardPreferences />
            </TabsContent>
            <TabsContent value='hardware'>
              <HardwarePreferences />
            </TabsContent>
            <TabsContent value='pipeline'>
              {preferences ? (
                <PipelinePreferences
                  value={preferences.pipeline}
                  models={models}
                  onChange={(pipeline) => edit({ ...preferences, pipeline })}
                />
              ) : (
                <LoadingPreferences />
              )}
            </TabsContent>
            <TabsContent value='providers'>
              {preferences ? (
                <ProviderPreferences
                  value={preferences.providers}
                  onChange={(providers) => edit({ ...preferences, providers })}
                />
              ) : (
                <LoadingPreferences />
              )}
            </TabsContent>
            <TabsContent value='models'>
              {preferences ? (
                <ModelsPreferences
                  value={preferences.models}
                  onChange={(models) => edit({ ...preferences, models })}
                />
              ) : (
                <LoadingPreferences />
              )}
            </TabsContent>
            <TabsContent value='fonts'>
              <FontsPreferences />
            </TabsContent>
            <TabsContent value='gallery'>
              <GalleryPreferences />
            </TabsContent>
            <TabsContent value='photoshop'>
              <PhotoshopPreferences />
            </TabsContent>
            <TabsContent value='typesetting'>
              {preferences ? (
                <TypesettingPreferences
                  value={preferences.renderer}
                  onChange={(renderer) => edit({ ...preferences, renderer })}
                />
              ) : (
                <LoadingPreferences />
              )}
            </TabsContent>
          </div>
        </ScrollArea>
      </main>
    </Tabs>
  )
}

function AppearancePreferences({
  value,
  privacy,
  onChange,
  onPrivacyChange,
}: {
  value: { data_dir?: string | null }
  privacy: { crash_reports?: boolean }
  onChange: (storage: { data_dir?: string | null }) => void
  onPrivacyChange: (privacy: { crash_reports?: boolean }) => void
}) {
  const { theme, setTheme } = useTheme()
  const { t, i18n } = useTranslation()
  const agentName = useKoharuStore((state) => state.agentName)
  const setAgentName = useKoharuStore((state) => state.setAgentName)
  // Hidden until Rust confirms a DSN: without one there is nowhere to
  // report, so the Privacy section would be a dead switch.
  const [crashReportsConfigured, setCrashReportsConfigured] = useState(false)
  useEffect(() => {
    let active = true
    void reportsConfigured().then((configured) => {
      if (active) setCrashReportsConfigured(configured)
    })
    return () => {
      active = false
    }
  }, [])
  const themes = [
    ['light', Sun],
    ['dark', Moon],
    ['system', Monitor],
  ] as const

  return (
    <PreferencePage
      title={t('settings.appearance.title')}
      description={t('settings.appearance.description')}
    >
      <PreferenceSection title={t('settings.appearance.interface')}>
        <PreferenceRow
          title={t('settings.appearance.theme')}
          description={t('settings.appearance.themeDescription')}
        >
          <ToggleGroup
            value={theme ? [theme] : []}
            onValueChange={([next]) => next && setTheme(next)}
            aria-label={t('settings.appearance.theme')}
            className='grid w-full grid-cols-3 gap-0 rounded-xl border border-input bg-background p-0.5'
          >
            {themes.map(([value, Icon]) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className='h-9 gap-1.5 text-[10px] text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground hover:aria-pressed:bg-primary/90'
              >
                <Icon className='size-3.5' /> {t(`settings.appearance.themes.${value}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.agentName')}
          description={t('settings.appearance.agentNameDescription')}
        >
          <Input
            value={agentName}
            maxLength={40}
            placeholder='Koharu'
            aria-label={t('settings.appearance.agentName')}
            className='h-8 text-[12px]'
            onChange={(event) => setAgentName(event.currentTarget.value)}
          />
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.dataFolder')}
          description={t('settings.appearance.dataFolderDescription')}
        >
          <Input
            value={value.data_dir ?? ''}
            placeholder={t('settings.appearance.dataFolderPlaceholder')}
            aria-label={t('settings.appearance.dataFolder')}
            className='h-8 text-[12px]'
            onChange={(event) => onChange({ data_dir: event.currentTarget.value.trim() || null })}
          />
        </PreferenceRow>
        <PreferenceRow title={t('settings.appearance.language')}>
          <Choice
            value={i18n.language}
            choices={nativeNames}
            label={t('settings.appearance.language')}
            onChange={(language) => void i18n.changeLanguage(language)}
          />
        </PreferenceRow>
      </PreferenceSection>
      <VisibleLabelsPreferences />
      {crashReportsConfigured && (
        <PreferenceSection title={t('settings.appearance.privacy')}>
          <PreferenceRow
            title={t('settings.appearance.crashReports')}
            description={t('settings.appearance.crashReportsDescription')}
          >
            <Switch
              aria-label={t('settings.appearance.crashReports')}
              checked={privacy.crash_reports ?? false}
              onCheckedChange={(crash_reports) => onPrivacyChange({ crash_reports })}
            />
          </PreferenceRow>
        </PreferenceSection>
      )}
    </PreferencePage>
  )
}

/** Every hideable label by group, with a switch per label and per group.
 * Hiding only stops the label being drawn; its state, filter and search keep
 * working, and the choice is this profile's, never the project's. */
function VisibleLabelsPreferences() {
  const { t } = useTranslation()
  const hidden = useKoharuStore((state) => state.hiddenLabels)
  const toggle = useKoharuStore((state) => state.toggleLabel)
  const showAll = useKoharuStore((state) => state.showAllLabels)
  return (
    <PreferenceSection
      title={t('settings.appearance.labels.title')}
      description={t('settings.appearance.labels.description')}
    >
      {labelGroups.map((group) => {
        const defs = labelDefs.filter((def) => def.group === group)
        const allVisible = defs.every((def) => !hidden.includes(def.id))
        return (
          <div key={group} className='grid gap-1'>
            <PreferenceRow title={t(`settings.appearance.labels.groups.${group}`)}>
              <Switch
                aria-label={t(`settings.appearance.labels.groups.${group}`)}
                checked={allVisible}
                onCheckedChange={(visible) => {
                  for (const def of defs) {
                    if (hidden.includes(def.id) === visible) toggle(def.id)
                  }
                }}
              />
            </PreferenceRow>
            {defs.length > 1 &&
              defs.map((def) => (
                <PreferenceRow key={def.id} title={t(def.nameKey)}>
                  <Switch
                    aria-label={t(def.nameKey)}
                    checked={!hidden.includes(def.id)}
                    onCheckedChange={() => toggle(def.id)}
                  />
                </PreferenceRow>
              ))}
          </div>
        )
      })}
      <PreferenceRow title={t('settings.appearance.labels.reset')}>
        <Button type='button' variant='outline' size='xs' onClick={showAll}>
          {t('settings.appearance.labels.reset')}
        </Button>
      </PreferenceRow>
    </PreferenceSection>
  )
}

/** Photoshop's canvas colors, in its menu's order. */
const canvasColors: CanvasColor[] = [
  'default',
  'black',
  'darkGray',
  'mediumGray',
  'lightGray',
  'custom',
]

/** The canvas's settings: the color around the page, and its grid's spacing, Photoshop's Guides,
 * Grid & Slices preferences: a gridline's distance and its subdivisions; the View menu shows and
 * snaps to the grid. */
function CanvasPreferences() {
  const { t } = useTranslation()
  const grid = useKoharuStore((state) => state.grid)
  const setGrid = useKoharuStore((state) => state.setGrid)
  const canvasColor = useKoharuStore((state) => state.canvasColor)
  const setCanvasColor = useKoharuStore((state) => state.setCanvasColor)
  const customCanvasColor = useKoharuStore((state) => state.customCanvasColor)
  const setCustomCanvasColor = useKoharuStore((state) => state.setCustomCanvasColor)
  const colors = Object.fromEntries(
    canvasColors.map((color) => [color, t(`settings.canvas.colors.${color}`)]),
  ) as Record<CanvasColor, string>

  return (
    <PreferencePage
      title={t('settings.canvas.title')}
      description={t('settings.canvas.description')}
    >
      {/* Photoshop's canvas color, which its menu on the area around the image picks. */}
      <PreferenceSection
        title={t('settings.canvas.background')}
        description={t('settings.canvas.backgroundDescription')}
      >
        <PreferenceRow title={t('settings.canvas.color')}>
          <div className='flex items-center gap-2'>
            <Choice
              value={canvasColor}
              choices={colors}
              label={t('settings.canvas.color')}
              onChange={setCanvasColor}
            />
            {canvasColor === 'custom' && (
              <ColorWell
                label={t('settings.canvas.customColor')}
                value={customCanvasColor}
                onChange={setCustomCanvasColor}
              />
            )}
          </div>
        </PreferenceRow>
      </PreferenceSection>
      <PreferenceSection
        title={t('settings.canvas.grid')}
        description={t('settings.canvas.gridDescription')}
      >
        <PreferenceRow
          title={t('settings.canvas.spacing')}
          description={t('settings.canvas.spacingDescription')}
          align='start'
        >
          <div className='grid grid-cols-2 gap-2'>
            <NumberField
              label={t('settings.canvas.gridlineEvery')}
              value={grid.every}
              min={1}
              max={10000}
              step={1}
              integer
              onChange={(every) => every !== null && setGrid({ every })}
            />
            <NumberField
              label={t('settings.canvas.subdivisions')}
              value={grid.subdivisions}
              min={1}
              max={100}
              step={1}
              integer
              onChange={(subdivisions) => subdivisions !== null && setGrid({ subdivisions })}
            />
          </div>
        </PreferenceRow>
      </PreferenceSection>
    </PreferencePage>
  )
}

function LoadingPreferences() {
  const { t } = useTranslation()
  return <p className='py-10 text-[12px] text-muted-foreground'>{t('settings.loading')}</p>
}
