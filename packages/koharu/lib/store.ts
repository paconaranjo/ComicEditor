'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type { LabelId } from '@/lib/labels'
import { toggleLabel } from '@/lib/labels'
import {
  defaultReaderSettings,
  readerProfileSettings,
  sanitizeReaderSettings,
  type ReaderProfile,
  type ReaderSettings,
} from '@/lib/reader'
import type { SpellLanguage } from '@/lib/search'
import type { Keys } from '@/lib/shortcuts'
import {
  sanitizeTypeBarCustomProfiles,
  sanitizeTypeBarGroups,
  type TypeBarCustomProfiles,
  type TypeBarGroups,
} from '@/lib/typeBar'
import {
  commands,
  type Bounds,
  type Grid,
  type LayerId,
  type Loading,
  type ManualKind,
  type PageId,
  type PipelineEvent,
  type RunId,
  type Size,
  type Stage,
  type Stamp,
  type Tool,
  type Transfer,
  type Typed,
  type Wand,
} from '@koharu/ipc/protocol'

export type CanvasTool = Tool
export const MIN_BRUSH_DIAMETER = 1
export function maxBrushDiameter(size: Size): number {
  // Assume that for all sizes below 2048 width, 128 is sufficient.
  // For anything above, scale by percentage greater than 2048 width.
  return Math.round(Math.max(size.width / 2048, 1.0) * 128)
}

/** The color around the page, as Photoshop's canvas color: the theme's, a gray, or a custom one. */
export type CanvasColor = 'default' | 'black' | 'darkGray' | 'mediumGray' | 'lightGray' | 'custom'

export interface CanvasBrush {
  diameter: number
  color: string
}

/** Where the page shows: a page point `p` sits at `p * zoom + (x, y)` in CSS pixels from the
 * canvas element's corner, turned `turn` degrees clockwise about `(about_x, about_y)`, as the
 * native canvas publishes it. */
export interface Camera {
  zoom: number
  x: number
  y: number
  turn: number
  about_x: number
  about_y: number
}

/** The right pane's tabs. */
export type Panel = 'layers' | 'story' | 'agent' | 'reference'
export type PipelineScope = 'selected-pages' | 'project'
/** Where the tool rail sits, as Photoshop's Tools panel: floating over the canvas as it
 * always has, or docked to either side so no page lies under it. */
export type ToolBarPlacement = 'floating' | 'left' | 'right'

/** A restoration waiting on its before/after preview: the two pictures as
 * object URLs, and what Apply and Discard each do next. Never persisted. */
export interface RestorePreview {
  before: string
  after: string
  apply: () => void
  discard: () => void
}
export const pipelineStages: readonly Stage[] = [
  'restore',
  'detect',
  'recognize',
  'inpaint',
  'translate',
]

/** The stages a run starts with: every stage but restoration. */
export const defaultProcessingStages: Stage[] = pipelineStages.filter(
  (stage) => stage !== 'restore',
)

/** A persisted stage selection, made safe to run: known stages only, in
 * pipeline order, and never empty — an empty or unknown selection would
 * leave the stage menu with nothing chosen and Run with nothing to do. */
export function sanitizeProcessingStages(stages: unknown): Stage[] {
  const chosen = Array.isArray(stages)
    ? pipelineStages.filter((stage) => stages.includes(stage))
    : []
  return chosen.length > 0 ? chosen : [...defaultProcessingStages]
}

/** A persisted dictionary variant choice, made safe to use: known
 * spelling languages only, each with a variant id the desktop command
 * still resolves (an id it no longer knows falls back to the default
 * variant there, so keeping the string is harmless). */
export function sanitizeDictionaryVariants(saved: unknown): Partial<Record<SpellLanguage, string>> {
  if (!saved || typeof saved !== 'object') return {}
  const clean: Partial<Record<SpellLanguage, string>> = {}
  for (const language of ['en', 'es', 'fr'] as const) {
    const variant = (saved as Record<string, unknown>)[language]
    if (typeof variant === 'string' && variant) clean[language] = variant
  }
  return clean
}

/** What the session log may say of a stage selection: known stage names
 * only, with anything else counted as `unknown`, never copied. */
export function stageSelectionDiagnostic(
  saved: unknown,
  sanitized: Stage[],
): { saved: string[]; sanitized: Stage[] } {
  return {
    saved: Array.isArray(saved)
      ? saved.map((stage) => (pipelineStages.includes(stage as Stage) ? String(stage) : 'unknown'))
      : ['unknown'],
    sanitized: [...sanitized],
  }
}

/** Sends the selection to the native session log, so choosing stages is
 * visible beside the run that uses them. A log line is never worth
 * breaking the choice over. */
function logStageSelection(source: 'saved' | 'changed', saved: unknown, sanitized: Stage[]): void {
  const diagnostic = stageSelectionDiagnostic(saved, sanitized)
  try {
    void commands
      .logStageSelection(source, diagnostic.saved, diagnostic.sanitized)
      .catch(() => undefined)
  } catch {
    // Outside the desktop shell there is no session log to write to.
  }
}

/** A pipeline run as the activity center shows it, from the pipeline's events. */
export interface Job {
  id: RunId
  state: 'running' | 'done' | 'failed' | 'stopped'
  /** The page stages done, of `total`. */
  completed: number
  total: number
  /** How far the running stage is inside its page (restoration's tiles),
   * when it reports it; null between stages. */
  progress: { completed: number; total: number; detail: string } | null
  /** The stage started last, and its page. */
  stage: Stage | null
  page: PageId | null
  error: string | null
  /** The pages a stage failed on. */
  failed: PageId[]
}

export interface PageRunSummary {
  updatedAt: number
  stages: Partial<Record<Stage, { state: 'done' | 'failed'; detail: string | null }>>
}

interface KoharuStore {
  initialized: boolean
  jobs: Record<string, Job>
  /** The last finished stage summary per page, kept for the session so it stays consultable
   * beside the page heading after the activity card goes. */
  pageRuns: Record<string, PageRunSummary>
  downloads: Record<string, Transfer>
  /** None while the canvas element is new, until the native canvas places the page in it. */
  camera: Camera | null
  /** Where the canvas's selection lies on the page as it's laid out, a point text's lines
   * included. */
  selectionBounds: Bounds | null
  /** The scale the canvas fits the selection's text at, 1 at its set size; none while the
   * selection shares none. */
  fitScale: number | null
  /** Where the area the canvas's marquee, lasso, and magic wand marked lies on the page. */
  area: Bounds | null
  /** The text the canvas is typing into, and its selected characters' style. */
  typing: Typed | null
  /** The colour the canvas's picker picked last, numbered so a repeat counts. */
  picked: { color: string; serial: number } | null
  selectedLayers: LayerId[]
  /** The selection the canvas has, so one it published isn't sent back to it. */
  canvasSelection: LayerId[]
  selectedPages: PageId[]
  tool: CanvasTool
  brush: CanvasBrush
  wand: Wand
  stamp: Stamp
  /** What the manual tool draws, as its options set it. */
  manual: ManualKind
  /** Whether editing a balloon's outline moves the selected text's path
   * frame with it; on by default, as the type bar's switch shows. */
  vectorLink: boolean
  /** The right pane's tab, which the canvas numbers the texts for while it's Story. */
  panel: Panel
  /** The text whose Story entry the pointer is over, outlined on the canvas. */
  storyHover: LayerId | null
  processingScope: PipelineScope
  processingStages: Stage[]
  restorePreview: RestorePreview | null
  settingsOpen: boolean
  /** The tab Settings opens on. */
  settingsTab: string
  /** Whether the canvas shows the page's scan alone. */
  original: boolean
  /** Whether the canvas shows its rulers, as Photoshop's View → Rulers. */
  rulers: boolean
  /** The tool rail's place and, docked, its columns; a view preference of this profile. */
  toolBarPlacement: ToolBarPlacement
  toolBarColumns: 1 | 2
  /** The grid over the page, and whether a drag snaps to it. */
  grid: Grid
  canvasColor: CanvasColor
  /** The custom color, kept while another is picked, as Photoshop keeps its last one. */
  customCanvasColor: string
  /** The keys the user gave commands and tools, as Settings → Keyboard sets them. */
  shortcuts: Keys
  /** Where the bars beside a selection are pinned, in CSS pixels from the canvas element's corner;
   * none while they follow it. */
  barPlace: { x: number; y: number } | null
  /** Whether the History window shows over the canvas. */
  historyOpen: boolean
  /** Whether the start view shows the gallery, not the projects. */
  galleryOpen: boolean
  /** The agent's custom name, as Settings → Appearance sets it; empty keeps the default. */
  agentName: string
  /** Interface labels the user hid (status chips, numbering, warnings); a view
   * preference of this profile, never part of the project. */
  hiddenLabels: LabelId[]
  /** The floating type bar's tool group per profile, as Settings →
   * Appearance → Floating bar sets them; a view preference of this
   * profile, never part of the project. */
  typeBarGroups: TypeBarGroups
  /** The profiles the user created for the floating type bar, beside the
   * three factory ones; each keeps its own name and tools. */
  typeBarCustomProfiles: TypeBarCustomProfiles
  /** The type bar profile chosen by hand: a factory profile's name or a
   * custom profile's id; `null` follows the reading order in
   * Settings → Stages, which is also where the specialized profile hands
   * back to. A custom profile that no longer exists hands back too. */
  typeBarProfile: string | null
  /** The spelling dictionary variant chosen per language in Settings →
   * Resources, by variant id; a language with no entry uses its default
   * variant. A view preference of this profile, never part of the project. */
  dictionaryVariants: Partial<Record<SpellLanguage, string>>
  /** Whether the main window reads the open project, not edits it. */
  reading: boolean
  /** Whether Leer is in its fullscreen presentation, with the app chrome hidden. Never persisted. */
  readerFullscreen: boolean
  /** Ajustes → Leer, general; a comic's own overrides sit beside it. */
  readerSettings: ReaderSettings
  readerProjectSettings: Record<string, Partial<ReaderSettings>>
  /** Whether the Reference tab shows: opened from Stages → Transfer, or
   * kept by a project that already holds a reference. Never persisted. */
  referenceOpen: boolean
  /** How far an extension's chapter loading into the open project went. */
  loading: Loading | null
  selectPages: (pages: PageId[]) => void
  showPanel: (panel: Panel) => void
  setStoryHover: (layer: LayerId | null) => void
  setProcessingScope: (scope: PipelineScope) => void
  setProcessingStages: (stages: Stage[]) => void
  setRestorePreview: (preview: RestorePreview | null) => void
  setSettingsOpen: (open: boolean, tab?: string) => void
  setOriginal: (original: boolean) => void
  setRulers: (rulers: boolean) => void
  setToolBarPlacement: (placement: ToolBarPlacement) => void
  setToolBarColumns: (columns: 1 | 2) => void
  setGrid: (grid: Partial<Grid>) => void
  setCanvasColor: (color: CanvasColor) => void
  setCustomCanvasColor: (color: string) => void
  setShortcuts: (shortcuts: Keys) => void
  setBarPlace: (place: { x: number; y: number } | null) => void
  setHistoryOpen: (open: boolean) => void
  setGalleryOpen: (open: boolean) => void
  setAgentName: (name: string) => void
  toggleLabel: (id: LabelId) => void
  showAllLabels: () => void
  setTypeBarGroups: (groups: TypeBarGroups) => void
  setTypeBarCustomProfiles: (profiles: TypeBarCustomProfiles) => void
  setTypeBarProfile: (profile: string | null) => void
  setDictionaryVariant: (language: SpellLanguage, variant: string) => void
  setReading: (reading: boolean) => void
  setReaderFullscreen: (fullscreen: boolean) => void
  setReaderSettings: (settings: Partial<ReaderSettings>) => void
  setReaderProjectSettings: (project: string, settings: Partial<ReaderSettings>) => void
  applyReaderProfile: (project: string | null, profile: Exclude<ReaderProfile, 'custom'>) => void
  resetReaderSettings: (project: string | null) => void
  setReferenceOpen: (open: boolean) => void
  selectLayers: (layers: LayerId[]) => void
  setTool: (tool: CanvasTool) => void
  setBrush: (brush: CanvasBrush) => void
  setWand: (wand: Partial<Wand>) => void
  setStamp: (stamp: Partial<Stamp>) => void
  setManual: (manual: ManualKind) => void
  setVectorLink: (vectorLink: boolean) => void
  dismissJob: (id: string) => void
  dismissDownload: (id: number) => void
}

export const useKoharuStore = create<KoharuStore>()(
  persist(
    (set, get) => ({
      initialized: false,
      jobs: {},
      pageRuns: {},
      downloads: {},
      camera: null,
      selectionBounds: null,
      fitScale: null,
      area: null,
      typing: null,
      picked: null,
      selectedLayers: [],
      canvasSelection: [],
      selectedPages: [],
      tool: 'select',
      brush: { diameter: 48, color: '#FFFFFF' },
      // Photoshop's defaults, as the canvas's.
      wand: { tolerance: 32, contiguous: true, antialias: true },
      stamp: { aligned: true },
      manual: 'balloon',
      vectorLink: true,
      panel: 'layers',
      storyHover: null,
      processingScope: 'project',
      processingStages: [...defaultProcessingStages],
      restorePreview: null,
      settingsOpen: false,
      settingsTab: 'appearance',
      original: false,
      rulers: false,
      toolBarPlacement: 'floating',
      toolBarColumns: 1,
      grid: { shown: false, snap: true, every: 100, subdivisions: 4 },
      canvasColor: 'default',
      customCanvasColor: '#808080',
      shortcuts: {},
      barPlace: null,
      historyOpen: false,
      galleryOpen: false,
      agentName: '',
      hiddenLabels: [],
      typeBarGroups: sanitizeTypeBarGroups(null),
      typeBarCustomProfiles: [],
      typeBarProfile: null,
      dictionaryVariants: {},
      reading: false,
      readerFullscreen: false,
      readerSettings: defaultReaderSettings,
      readerProjectSettings: {},
      referenceOpen: false,
      loading: null,
      selectPages: (selectedPages) => set({ selectedPages: [...new Set(selectedPages)] }),
      showPanel: (panel) => set({ panel, storyHover: null }),
      setStoryHover: (storyHover) => set({ storyHover }),
      setProcessingScope: (processingScope) => set({ processingScope }),
      setProcessingStages: (processingStages) => {
        const sanitized = sanitizeProcessingStages(processingStages)
        logStageSelection('changed', processingStages, sanitized)
        set({ processingStages: sanitized })
      },
      setRestorePreview: (restorePreview) => set({ restorePreview }),
      setSettingsOpen: (settingsOpen, settingsTab = 'appearance') =>
        set({ settingsOpen, settingsTab }),
      setOriginal: (original) => set({ original }),
      setRulers: (rulers) => set({ rulers }),
      setToolBarPlacement: (toolBarPlacement) => set({ toolBarPlacement }),
      setToolBarColumns: (toolBarColumns) => set({ toolBarColumns }),
      setGrid: (grid) => set((state) => ({ grid: { ...state.grid, ...grid } })),
      setCanvasColor: (canvasColor) => set({ canvasColor }),
      setCustomCanvasColor: (customCanvasColor) => set({ customCanvasColor }),
      setShortcuts: (shortcuts) => set({ shortcuts }),
      setBarPlace: (barPlace) => set({ barPlace }),
      setHistoryOpen: (historyOpen) => set({ historyOpen }),
      setGalleryOpen: (galleryOpen) => set({ galleryOpen }),
      setAgentName: (agentName) => set({ agentName }),
      toggleLabel: (id) => set((state) => ({ hiddenLabels: toggleLabel(state.hiddenLabels, id) })),
      showAllLabels: () => set({ hiddenLabels: [] }),
      setTypeBarGroups: (typeBarGroups) =>
        set({ typeBarGroups: sanitizeTypeBarGroups(typeBarGroups) }),
      setTypeBarCustomProfiles: (typeBarCustomProfiles) =>
        set({ typeBarCustomProfiles: sanitizeTypeBarCustomProfiles(typeBarCustomProfiles) }),
      setTypeBarProfile: (typeBarProfile) => set({ typeBarProfile }),
      setDictionaryVariant: (language, variant) =>
        set((state) => ({
          dictionaryVariants: { ...state.dictionaryVariants, [language]: variant },
        })),
      setReading: (reading) =>
        set({ reading, readerFullscreen: reading ? get().readerFullscreen : false }),
      setReaderFullscreen: (readerFullscreen) => set({ readerFullscreen }),
      setReaderSettings: (settings) =>
        set((state) => ({
          readerSettings: sanitizeReaderSettings({
            ...state.readerSettings,
            ...settings,
            profile: settings.profile ?? 'custom',
          }),
        })),
      setReaderProjectSettings: (project, settings) =>
        set((state) => ({
          readerProjectSettings: {
            ...state.readerProjectSettings,
            [project]: {
              ...state.readerProjectSettings[project],
              ...settings,
              profile: settings.profile ?? 'custom',
            },
          },
        })),
      applyReaderProfile: (project, profile) => {
        const settings = readerProfileSettings(profile)
        if (project) get().setReaderProjectSettings(project, settings)
        else get().setReaderSettings(settings)
      },
      resetReaderSettings: (project) =>
        set((state) => {
          if (!project) return { readerSettings: defaultReaderSettings }
          const readerProjectSettings = { ...state.readerProjectSettings }
          delete readerProjectSettings[project]
          return { readerProjectSettings }
        }),
      setReferenceOpen: (referenceOpen) => set({ referenceOpen }),
      selectLayers: (selectedLayers) => set({ selectedLayers: [...new Set(selectedLayers)] }),
      setTool: (tool) => set({ tool }),
      setBrush: (brush) => set({ brush }),
      setWand: (wand) => set((state) => ({ wand: { ...state.wand, ...wand } })),
      setStamp: (stamp) => set((state) => ({ stamp: { ...state.stamp, ...stamp } })),
      setManual: (manual) => set({ manual }),
      setVectorLink: (vectorLink) => set({ vectorLink }),
      dismissJob: (id) =>
        set((state) => {
          const jobs = { ...state.jobs }
          delete jobs[id]
          return { jobs }
        }),
      dismissDownload: (id) =>
        set((state) => {
          const downloads = { ...state.downloads }
          delete downloads[String(id)]
          return { downloads }
        }),
    }),
    {
      name: 'koharu.workspace',
      // The choices a user makes once and expects again next time, as Photoshop keeps its tool,
      // brush, tool options, rulers, grid, canvas color, keys, and where a bar is pinned; what's
      // selected, running, or open starts afresh.
      partialize: ({
        tool,
        brush,
        wand,
        stamp,
        manual,
        vectorLink,
        rulers,
        toolBarPlacement,
        toolBarColumns,
        grid,
        canvasColor,
        customCanvasColor,
        shortcuts,
        barPlace,
        processingScope,
        processingStages,
        galleryOpen,
        agentName,
        hiddenLabels,
        typeBarGroups,
        typeBarCustomProfiles,
        typeBarProfile,
        dictionaryVariants,
        readerSettings,
        readerProjectSettings,
      }) => ({
        tool,
        brush,
        wand,
        stamp,
        manual,
        vectorLink,
        rulers,
        toolBarPlacement,
        toolBarColumns,
        grid,
        canvasColor,
        customCanvasColor,
        shortcuts,
        barPlace,
        processingScope,
        processingStages,
        galleryOpen,
        agentName,
        hiddenLabels,
        typeBarGroups,
        typeBarCustomProfiles,
        typeBarProfile,
        dictionaryVariants,
        readerSettings,
        readerProjectSettings,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<KoharuStore>
        const processingStages = sanitizeProcessingStages(saved.processingStages)
        logStageSelection('saved', saved.processingStages, processingStages)
        return {
          ...current,
          ...saved,
          processingStages,
          manual: (['panel', 'balloon', 'caption', 'sfx', 'text'] as const).includes(
            saved.manual as ManualKind,
          )
            ? (saved.manual as ManualKind)
            : current.manual,
          typeBarGroups: sanitizeTypeBarGroups(saved.typeBarGroups),
          typeBarCustomProfiles: sanitizeTypeBarCustomProfiles(saved.typeBarCustomProfiles),
          typeBarProfile: typeof saved.typeBarProfile === 'string' ? saved.typeBarProfile : null,
          dictionaryVariants: sanitizeDictionaryVariants(saved.dictionaryVariants),
          readerSettings: sanitizeReaderSettings(saved.readerSettings),
          readerProjectSettings: Object.fromEntries(
            Object.entries(saved.readerProjectSettings ?? {}).map(([project, settings]) => {
              const clean = sanitizeReaderSettings({ ...defaultReaderSettings, ...settings })
              return [
                project,
                Object.fromEntries(
                  Object.keys(settings ?? {}).map((key) => [
                    key,
                    clean[key as keyof ReaderSettings],
                  ]),
                ),
              ]
            }),
          ),
        }
      },
    },
  ),
)

/** Every run's events so far, as the editor loads. */
export function receiveRuns(events: PipelineEvent[]): void {
  const jobs: Record<string, Job> = {}
  let pageRuns: Record<string, PageRunSummary> = {}
  for (const event of events) {
    jobs[String(event.run)] = fold(jobs[String(event.run)], event)
    pageRuns = foldSummary(pageRuns, event)
  }
  useKoharuStore.setState({ initialized: true, jobs, pageRuns })
}

export function receivePipeline(event: PipelineEvent): void {
  useKoharuStore.setState((state) => ({
    jobs: { ...state.jobs, [String(event.run)]: fold(state.jobs[String(event.run)], event) },
    pageRuns: foldSummary(state.pageRuns, event),
  }))
}

/** Keeps each page's last stage outcome and its full detail (for example the shadow
 * detection counts), which the activity card only shows truncated while running. */
function foldSummary(
  pageRuns: Record<string, PageRunSummary>,
  event: PipelineEvent,
): Record<string, PageRunSummary> {
  if (event.kind === 'queued' || event.kind === 'ended' || event.kind === 'started') return pageRuns
  const page = String(event.page)
  const current = pageRuns[page] ?? { updatedAt: 0, stages: {} }
  const previous = current.stages[event.stage]
  const stage =
    event.kind === 'progress'
      ? { state: previous?.state ?? ('done' as const), detail: event.detail }
      : event.kind === 'failed'
        ? { state: 'failed' as const, detail: event.reason }
        : { state: 'done' as const, detail: previous?.detail ?? null }
  // Progress alone is not a finished summary yet, unless it carries the stage detail.
  if (event.kind === 'progress' && !previous && event.stage !== 'detect') return pageRuns
  return {
    ...pageRuns,
    [page]: {
      updatedAt: Date.now(),
      stages: { ...current.stages, [event.stage]: stage },
    },
  }
}

/** `job` with a page a stage failed on, which shows once the run ends. */
function failed(job: Job, { page, reason }: { page: PageId; reason: string }): Job {
  return { ...job, error: reason, failed: [...job.failed, page] }
}

function fold(job: Job | undefined, event: PipelineEvent): Job {
  const current: Job = job ?? {
    id: event.run,
    state: 'running',
    completed: 0,
    total: 0,
    progress: null,
    stage: null,
    page: null,
    error: null,
    failed: [],
  }
  switch (event.kind) {
    case 'queued':
      return { ...current, total: event.steps }
    case 'started':
      return { ...current, stage: event.stage, page: event.page, progress: null }
    case 'progress':
      return {
        ...current,
        stage: event.stage,
        page: event.page,
        progress: { completed: event.completed, total: event.total, detail: event.detail },
      }
    case 'finished':
      return { ...current, completed: current.completed + 1, progress: null }
    case 'failed':
      return { ...failed(current, event), completed: current.completed + 1 }
    case 'ended': {
      const { outcome } = event
      const ended = outcome.kind === 'failed' ? failed(current, outcome) : current
      return { ...ended, state: ended.failed.length > 0 ? 'failed' : outcome.kind }
    }
  }
}

export function receiveDownload(download: Transfer): void {
  useKoharuStore.setState((state) => {
    const downloads = { ...state.downloads }
    if (download.state === 'Finished') delete downloads[String(download.id)]
    else downloads[String(download.id)] = download
    return { downloads }
  })
}

/** A selection the canvas made. */
export function receiveCanvasSelection(layers: LayerId[]): void {
  useKoharuStore.setState({ selectedLayers: [...new Set(layers)], canvasSelection: layers })
}

export function receivePickedColor(color: string): void {
  useKoharuStore.setState((state) => ({
    picked: { color, serial: (state.picked?.serial ?? 0) + 1 },
  }))
}

/** The agent's display name: the custom one trimmed, or `fallback` while it's empty. */
export function agentDisplayName(name: string, fallback = 'Koharu'): string {
  return name.trim() || fallback
}
