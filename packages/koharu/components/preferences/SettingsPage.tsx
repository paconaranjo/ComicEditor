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
  TriangleAlert,
  Type,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Choice } from '@/components/controls/Choice'
import {
  TypeBarCustomize,
  TypeBarProfileSelector,
} from '@/components/editor/TypeBarCustomize'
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
import { labelDefs, labelGroups, type LabelDef, type LabelId } from '@/lib/labels'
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
import type { TypeBarProfile } from '@/lib/typeBar'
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
                  defaultProfile={
                    preferences.pipeline?.detector?.reading_order === 'manga'
                      ? 'oriental'
                      : 'western'
                  }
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
  defaultProfile,
  value,
  privacy,
  onChange,
  onPrivacyChange,
}: {
  defaultProfile: TypeBarProfile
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
      <FloatingBarPreferences defaultProfile={defaultProfile} />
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

/**
 * The floating type bar's profiles: each keeps its own tools in its own
 * order, chosen here or from the bar itself. The reading order in
 * Settings → Stages picks the western or oriental profile by default;
 * the specialized one is chosen by hand and hands back to that default.
 */
function FloatingBarPreferences({ defaultProfile }: { defaultProfile: TypeBarProfile }) {
  const { t } = useTranslation()
  const chosen = useKoharuStore((state) => state.typeBarProfile)
  const setChosen = useKoharuStore((state) => state.setTypeBarProfile)
  const profile = chosen ?? defaultProfile
  return (
    <PreferenceSection
      title={t('settings.appearance.typeBar.title')}
      description={t('settings.appearance.typeBar.description')}
    >
      <div className='mb-3'>
        <TypeBarProfileSelector
          profile={profile}
          onChange={(next) => setChosen(next === defaultProfile ? null : next)}
        />
      </div>
      <TypeBarCustomize profile={profile} />
    </PreferenceSection>
  )
}

/** Every hideable label by group, each card showing the label as it is drawn
 * and what it means, with a switch per label and a master switch per group.
 * Hiding only stops the label being drawn; its state, filter and search keep
 * working, and the choice is this profile's, never the project's. */
function VisibleLabelsPreferences() {
  const { t } = useTranslation()
  const hidden = useKoharuStore((state) => state.hiddenLabels)
  const toggle = useKoharuStore((state) => state.toggleLabel)
  const showAll = useKoharuStore((state) => state.showAllLabels)
  const [resetDone, setResetDone] = useState(false)
  useEffect(() => {
    if (!resetDone) return
    const timer = setTimeout(() => setResetDone(false), 3200)
    return () => clearTimeout(timer)
  }, [resetDone])
  const visible = (id: LabelId) => !hidden.includes(id)
  return (
    <section>
      <div className='mb-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(260px,340px)] lg:items-start'>
        <div>
          <h3 className='text-[12px] font-semibold'>{t('settings.appearance.labels.title')}</h3>
          <p className='mt-0.5 max-w-xl text-[11px] leading-4 text-muted-foreground'>
            {t('settings.appearance.labels.description')}
          </p>
        </div>
        {/* A sample Script block, so the switches below show their effect at once. */}
        <div>
          <div className='mb-2 flex flex-wrap items-baseline gap-x-2'>
            <h4 className='text-[12px] font-semibold'>
              {t('settings.appearance.labels.preview.title')}
            </h4>
            <p className='text-[10px] text-muted-foreground'>
              {t('settings.appearance.labels.preview.description')}
            </p>
          </div>
          <div className='rounded-xl border border-border/80 bg-[var(--surface-panel)] p-3.5'>
            <div className='flex min-h-6 flex-wrap items-center gap-1.5'>
              {visible('numbering') && <LabelSample id='numbering' />}
              {visible('status.doubtful') && <LabelSample id='status.doubtful' />}
              {visible('kind') && <LabelSample id='kind' />}
            </div>
            <div className='mt-2.5 grid gap-1'>
              <div className='flex items-baseline gap-3'>
                <span className='w-[92px] shrink-0 text-[9px] font-semibold tracking-[0.12em] text-muted-foreground uppercase'>
                  {t('inspector.source')}
                </span>
                <span className='text-[13px] text-muted-foreground'>
                  {t('settings.appearance.labels.preview.source')}
                </span>
              </div>
              <div className='flex items-baseline gap-3'>
                <span className='w-[92px] shrink-0 text-[9px] font-semibold tracking-[0.12em] text-muted-foreground uppercase'>
                  {t('inspector.translation')}
                </span>
                <span className='text-[13px]'>
                  {t('settings.appearance.labels.preview.translation')}
                </span>
              </div>
            </div>
            {visible('issue.glossary') && (
              <div className='mt-2.5'>
                <LabelSample id='issue.glossary' />
              </div>
            )}
          </div>
        </div>
      </div>
      <div className='grid gap-4'>
        {labelGroups.map((group) => {
          const defs = labelDefs.filter((def) => def.group === group)
          const shown = defs.filter((def) => visible(def.id)).length
          const allVisible = shown === defs.length
          const someVisible = shown > 0 && !allVisible
          return (
            <section
              key={group}
              className='overflow-hidden rounded-xl border border-border/80 bg-[var(--surface-panel)]'
            >
              <div className='flex items-center gap-4 border-b border-border/80 bg-foreground/[0.03] px-4 py-3'>
                <div className='min-w-0 flex-1'>
                  <h4 className='text-[12px] font-semibold'>
                    {t(`settings.appearance.labels.groups.${group}`)}
                  </h4>
                  <p className='mt-0.5 text-[11px] leading-4 text-muted-foreground'>
                    {t(`settings.appearance.labels.groupDescriptions.${group}`)}
                  </p>
                </div>
                <div className='flex shrink-0 items-center gap-2.5'>
                  <span className='text-right leading-tight'>
                    <span className='block text-[11px] font-semibold text-primary'>
                      {t(
                        group === 'warnings'
                          ? 'settings.appearance.labels.allWarnings'
                          : 'settings.appearance.labels.all',
                      )}
                    </span>
                    <span className='block text-[10px] text-muted-foreground tabular-nums'>
                      {t('settings.appearance.labels.visibleCount', {
                        visible: shown,
                        total: defs.length,
                      })}
                    </span>
                  </span>
                  <Switch
                    aria-label={t('settings.appearance.labels.masterLabel', {
                      group: t(`settings.appearance.labels.groups.${group}`),
                    })}
                    aria-checked={someVisible ? 'mixed' : allVisible}
                    checked={allVisible}
                    className={
                      someVisible
                        ? 'data-unchecked:bg-primary/45 dark:data-unchecked:bg-primary/45 [&_[data-slot=switch-thumb]]:translate-x-[7px]!'
                        : undefined
                    }
                    onCheckedChange={(next) => {
                      for (const def of defs) {
                        if (hidden.includes(def.id) === next) toggle(def.id)
                      }
                    }}
                  />
                </div>
              </div>
              <ul className='grid grid-cols-[repeat(auto-fit,minmax(min(230px,100%),1fr))] gap-2.5 p-3.5'>
                {defs.map((def) => (
                  <LabelCard
                    key={def.id}
                    def={def}
                    visible={visible(def.id)}
                    onToggle={() => toggle(def.id)}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </div>
      <div className='mt-4 flex flex-wrap items-center gap-3'>
        <Button
          type='button'
          variant='outline'
          size='xs'
          className='h-7 px-2.5 text-[11px]'
          onClick={() => {
            showAll()
            setResetDone(true)
          }}
        >
          {t('settings.appearance.labels.reset')}
        </Button>
        <p
          className={
            resetDone
              ? 'text-[11px] text-emerald-600 dark:text-emerald-400'
              : 'text-[11px] text-muted-foreground'
          }
        >
          {t(
            resetDone
              ? 'settings.appearance.labels.resetDone'
              : 'settings.appearance.labels.resetDescription',
          )}
        </p>
      </div>
    </section>
  )
}

/** One label's card: the label as drawn, its name and meaning, and its switch. */
function LabelCard({
  def,
  visible,
  onToggle,
}: {
  def: LabelDef
  visible: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation()
  return (
    <li className='rounded-xl border border-border/60 bg-foreground/[0.03] p-3'>
      <div className='flex min-h-6 items-center justify-between gap-3'>
        <span aria-hidden className={visible ? undefined : 'opacity-40 grayscale'}>
          <LabelSample id={def.id} />
        </span>
        <Switch
          aria-label={t('labels.show', { name: t(def.nameKey) })}
          checked={visible}
          onCheckedChange={onToggle}
        />
      </div>
      <p
        className={
          visible
            ? 'mt-2 text-[12px] font-medium'
            : 'mt-2 text-[12px] font-medium text-muted-foreground'
        }
      >
        {t(def.nameKey)}
      </p>
      <p className='mt-0.5 text-[11px] leading-4 text-muted-foreground'>{t(def.descriptionKey)}</p>
    </li>
  )
}

/** The status chips' colours, as the Script panel draws them. */
const statusStyles: Record<string, string> = {
  pending: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-600 dark:text-zinc-300',
  untranslated: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  doubtful: 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  translated: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  approved: 'border-emerald-600/60 bg-emerald-500/25 text-emerald-800 dark:text-emerald-200',
  protected: 'border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300',
}

const statusDots: Record<string, string> = {
  pending: 'bg-zinc-400',
  untranslated: 'bg-red-500',
  doubtful: 'bg-amber-500',
  translated: 'bg-sky-500',
  approved: 'bg-emerald-600',
  protected: 'bg-purple-500',
}

/** A label drawn as the Script draws it, for the cards and the preview. */
function LabelSample({ id }: { id: LabelId }) {
  const { t } = useTranslation()
  const def = labelDefs.find((held) => held.id === id)
  if (!def) return null
  if (id === 'numbering') {
    return (
      <span className='inline-grid h-5 min-w-5 place-items-center rounded-full border border-primary bg-primary px-1.5 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums'>
        4
      </span>
    )
  }
  if (id === 'kind') {
    return (
      <span className='text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase'>
        {t('story.sfx')}
      </span>
    )
  }
  if (def.group === 'warnings') {
    return (
      <span className='inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 text-[9px] leading-4 font-medium whitespace-nowrap text-amber-800 dark:text-amber-200'>
        <TriangleAlert aria-hidden className='size-3' />
        {t(def.nameKey)}
      </span>
    )
  }
  const status = id.split('.').pop() ?? ''
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] leading-4 font-medium whitespace-nowrap ${statusStyles[status]}`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${statusDots[status]}`} />
      {t(def.nameKey)}
    </span>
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
