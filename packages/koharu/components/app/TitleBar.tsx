'use client'

import { useIsMutating } from '@tanstack/react-query'
import { getVersion } from '@tauri-apps/api/app'
import { openUrl } from '@tauri-apps/plugin-opener'
import { BookOpen, FilePlus2, FolderOpen, LoaderCircle, PenLine } from 'lucide-react'
import Image from 'next/image'
import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'

import { AboutDialog } from '@/components/app/AboutDialog'
import { useMacOS, WindowControls } from '@/components/app/WindowChrome'
import { Choice } from '@/components/controls/Choice'
import { zoomStep } from '@/components/editor/CanvasWorkspace'
import { allLayers, removableLayers, translucentBlocks } from '@/lib/document'
import { logoStatic } from '@/lib/logo'
import {
  pageStoryQuery,
  queryClient,
  send,
  useCommand,
  useImportPages,
  usePage,
  usePaste,
  usePreferences,
  useProject,
  useSavePreferences,
} from '@/lib/queries'
import { applyDefaultStyles, deleteSelection } from '@/lib/scene'
import { useKeyboard, type Shortcut } from '@/lib/shortcuts'
import { useKoharuStore } from '@/lib/store'
import { checkForUpdate, checkSignedUpdate, type Release, type SignedUpdate } from '@/lib/updates'
import {
  commands,
  type ExportFormat,
  type ImageFormat,
  type LayerId,
  type PageId,
} from '@koharu/ipc/protocol'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@koharu/ui/components/alert-dialog'
import { Button } from '@koharu/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@koharu/ui/components/dialog'
import {
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger as UiMenubarTrigger,
} from '@koharu/ui/components/menubar'
import { Slider } from '@koharu/ui/components/slider'
import { ToggleGroup, ToggleGroupItem } from '@koharu/ui/components/toggle-group'
import { cn } from '@koharu/ui/lib/utils'

export function TitleBar() {
  const { t } = useTranslation()
  const [aboutOpen, setAboutOpen] = useState(false)
  const [update, setUpdate] = useState<UpdateState>()
  const [updateOpen, setUpdateOpen] = useState(false)
  const askUpdate = async () => {
    setUpdate({ kind: 'checking' })
    setUpdateOpen(true)
    try {
      const current = await getVersion()
      // The signed updater first: it can download and install in place.
      // Until a signed manifest is published it answers with an error, and
      // the release page below remains the way to update.
      const signed = await checkSignedUpdate().catch(() => null)
      if (signed) {
        setUpdate({ kind: 'signed', update: signed })
        return
      }
      const release = await checkForUpdate(current)
      setUpdate(release ? { kind: 'available', release } : { kind: 'current', current })
    } catch {
      setUpdate({ kind: 'error' })
    }
  }
  // Kept once asked for, so the dialog closes in place.
  const [exportOptions, setExportOptions] = useState<ExportOptions>()
  const [exportOpen, setExportOpen] = useState(false)
  const askExportOptions = (options: ExportOptions) => {
    setExportOptions(options)
    setExportOpen(true)
  }
  const [replacing, setReplacing] = useState<Replacing>()
  const [replaceOpen, setReplaceOpen] = useState(false)
  const askReplace = (replacing: Replacing) => {
    setReplacing(replacing)
    setReplaceOpen(true)
  }
  // An export stopped by blocks under full opacity, to run as it is or go
  // back to the first of them. Opacity set from Layers reaches the export,
  // so it is asked about, never silently flattened.
  const [opacityExport, setOpacityExport] = useState<OpacityExport>()
  const [opacityOpen, setOpacityOpen] = useState(false)
  const guardExport = async (
    exportPages: PageId[] | null,
    format: ExportFormat,
    run: () => void,
  ) => {
    const scope = exportPages ?? pages.map(({ id }) => id)
    const affected: OpacityExport['affected'] = []
    for (const id of scope) {
      const data = await queryClient.fetchQuery(pageStoryQuery(id)).catch(() => null)
      if (!data) continue
      const number = pages.findIndex((candidate) => candidate.id === id) + 1
      for (const block of translucentBlocks(data.page.layers)) {
        affected.push({ page: id, pageNumber: number, ...block })
      }
    }
    if (affected.length === 0) {
      run()
      return
    }
    setOpacityExport({ affected, psd: typeof format === 'object' && 'psd' in format, run })
    setOpacityOpen(true)
  }
  const macOS = useMacOS()
  const project = useProject().data
  const preferences = usePreferences().data
  const savePreferences = useSavePreferences()
  const pageQuery = usePage(Boolean(project))
  const pages = project?.pages ?? []
  const page = project ? (pageQuery.data ?? null) : null
  const pageNumber = page ? pages.findIndex((candidate) => candidate.id === page.id) + 1 : 0
  const history = project?.history
  const original = useKoharuStore((state) => state.original)
  const setOriginal = useKoharuStore((state) => state.setOriginal)
  const rulers = useKoharuStore((state) => state.rulers)
  const setRulers = useKoharuStore((state) => state.setRulers)
  const grid = useKoharuStore((state) => state.grid)
  const setGrid = useKoharuStore((state) => state.setGrid)
  const historyOpen = useKoharuStore((state) => state.historyOpen)
  const setHistoryOpen = useKoharuStore((state) => state.setHistoryOpen)
  const selectedLayers = useKoharuStore((state) => state.selectedLayers)
  const selectLayers = useKoharuStore((state) => state.selectLayers)
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const setSettingsOpen = useKoharuStore((state) => state.setSettingsOpen)
  const settingsOpen = useKoharuStore((state) => state.settingsOpen)
  const reading = useKoharuStore((state) => state.reading)
  const setReading = useKoharuStore((state) => state.setReading)
  // Undo, Redo, Select All Layers and Delete act on the editor's page, Paste shows the page it
  // adds there, and the View menu changes how the editor shows it, so, as their shortcuts, only
  // while it shows. The reader draws its pages on the same canvas, fit and as they are.
  const editing = !settingsOpen && !reading
  const { importPages, importing } = useImportPages()
  const paste = usePaste()
  const exportable = pages.map(({ id }) => id).filter((id) => selectedPages.includes(id))

  /** Opens a prefilled GitHub issue in the ComicEditor repository. */
  const sendFeedback = async () => {
    const version = await getVersion().catch(() => 'desconocida')
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
    const os = nav.userAgentData?.platform ?? navigator.platform ?? 'desconocido'
    const title = '[Comentarios] '
    const body = [
      '## ¿Qué pasó?',
      '',
      '<!-- Describe el problema o la sugerencia. -->',
      '',
      '## Pasos para reproducirlo',
      '',
      '1. ',
      '',
      '## Comportamiento esperado',
      '',
      '',
      '## Entorno',
      '',
      `- ComicEditor: ${version}`,
      `- Sistema operativo: ${os}`,
      `- Agente de usuario: ${navigator.userAgent}`,
      `- Idioma de la interfaz: ${navigator.language}`,
    ].join('\n')
    const params = new URLSearchParams({ title, body })
    await openUrl(`https://github.com/paconaranjo/ComicEditor/issues/new?${params}`)
  }

  return (
    <>
      <header
        data-tauri-drag-region='deep'
        className='relative flex h-10 shrink-0 items-center bg-[var(--surface-titlebar)] text-[12px]'
      >
        {macOS ? (
          <div className='w-[84px] shrink-0' />
        ) : (
          <div className='relative z-10 flex h-full w-10 shrink-0 items-center justify-center rounded-br-lg'>
            <Image
              className='pointer-events-none'
              src={logoStatic}
              alt='ComicEditor'
              width={16}
              height={16}
              draggable={false}
              priority
            />
          </div>
        )}
        <Menubar className='relative z-10 h-full shrink-0 gap-0 border-0 bg-transparent p-0 shadow-none'>
          <MenubarMenu>
            <MenubarTrigger>{t('menu.file')}</MenubarTrigger>
            <MenubarContent>
              <MenubarSub>
                <MenubarSubTrigger disabled={!project || importing} aria-busy={importing}>
                  {importing && <LoaderCircle className='animate-spin' aria-hidden='true' />}
                  {importing ? t('navigator.importing') : t('menu.import')}
                </MenubarSubTrigger>
                <MenubarSubContent>
                  <MenubarItem disabled={importing} onClick={() => importPages('files')}>
                    <FilePlus2 />
                    {t('navigator.importFiles')}
                  </MenubarItem>
                  <MenubarItem disabled={importing} onClick={() => importPages('folder')}>
                    <FolderOpen />
                    {t('navigator.importFolder')}
                  </MenubarItem>
                </MenubarSubContent>
              </MenubarSub>
              <ExportMenu
                label='menu.export'
                pages={null}
                disabled={pages.length === 0}
                onOptions={askExportOptions}
                onReplacing={askReplace}
                onGuard={guardExport}
              />
              <ExportMenu
                label='menu.exportSelected'
                pages={exportable}
                disabled={exportable.length === 0}
                onOptions={askExportOptions}
                onReplacing={askReplace}
                onGuard={guardExport}
              />
              <MenubarSeparator />
              {/* Google Docs' Use my default styles and Save as my default styles: a project keeps
                its own styles, which Preferences' only start. */}
              <MenubarItem
                disabled={!project || !preferences}
                onClick={() =>
                  preferences && send(applyDefaultStyles, preferences.renderer.styles ?? {})
                }
              >
                {t('menu.useDefaultStyles')}
              </MenubarItem>
              <MenubarItem
                disabled={!project || !preferences}
                onClick={() =>
                  project &&
                  preferences &&
                  savePreferences.mutate({
                    ...preferences,
                    renderer: { ...preferences.renderer, styles: project.meta.styles ?? {} },
                  })
                }
              >
                {t('menu.saveDefaultStyles')}
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem disabled={!project} onClick={() => send(commands.close)}>
                {t('menu.closeProject')}
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem onClick={() => setSettingsOpen(true)}>{t('menu.settings')}</MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>{t('menu.edit')}</MenubarTrigger>
            <MenubarContent>
              <MenubarItem
                disabled={!editing || !history || history.current === 0}
                onClick={() => send(commands.undo)}
              >
                {t('menu.undo')}
                <KeyShortcut shortcut='undo' />
              </MenubarItem>
              <MenubarItem
                disabled={!editing || !history || history.current >= history.steps.length}
                onClick={() => send(commands.redo)}
              >
                {t('menu.redo')}
                <KeyShortcut shortcut='redo' />
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem disabled={!editing || !project || importing} onClick={() => paste.run()}>
                {t('menu.paste')}
                <KeyShortcut shortcut='paste' />
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem
                disabled={!editing || !page}
                onClick={() => selectLayers(allLayers(page?.layers ?? []))}
              >
                {t('menu.selectAllLayers')}
                <KeyShortcut shortcut='selectAll' />
              </MenubarItem>
              <MenubarItem
                disabled={
                  !editing || removableLayers(page?.layers ?? [], selectedLayers).length === 0
                }
                variant='destructive'
                onClick={() => send(deleteSelection, selectedLayers, page?.layers ?? [])}
              >
                {t('menu.delete')}
                <KeyShortcut shortcut='delete' />
              </MenubarItem>
              <MenubarSeparator />
              {/* Frees the GPU, as Photoshop's Edit → Purge frees memory. */}
              <MenubarItem onClick={() => send(commands.unload)}>
                {t('menu.unloadModels')}
              </MenubarItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>{t('menu.view')}</MenubarTrigger>
            {/* As wide as its longest item, so a long label and its shortcut keep one line. */}
            <MenubarContent className='w-max'>
              <MenubarItem disabled={!editing || !page} onClick={() => zoomStep(1)}>
                {t('menu.zoomIn')}
                <KeyShortcut shortcut='zoomIn' />
              </MenubarItem>
              <MenubarItem disabled={!editing || !page} onClick={() => zoomStep(-1)}>
                {t('menu.zoomOut')}
                <KeyShortcut shortcut='zoomOut' />
              </MenubarItem>
              <MenubarItem disabled={!editing || !page} onClick={() => send(commands.fit)}>
                {t('menu.fit')}
                <KeyShortcut shortcut='fit' />
              </MenubarItem>
              <MenubarItem disabled={!editing || !page} onClick={() => send(commands.setZoom, 1)}>
                {t('menu.actualSize')}
                <KeyShortcut shortcut='actualSize' />
              </MenubarItem>
              <MenubarCheckboxItem
                disabled={!editing || !page}
                checked={original}
                onCheckedChange={setOriginal}
                closeOnClick
              >
                {t('menu.original')}
                <KeyShortcut shortcut='original' />
              </MenubarCheckboxItem>
              <MenubarSeparator />
              <MenubarCheckboxItem
                disabled={!editing || !page}
                checked={rulers}
                onCheckedChange={setRulers}
                closeOnClick
              >
                {t('menu.rulers')}
                <KeyShortcut shortcut='rulers' />
              </MenubarCheckboxItem>
              <MenubarCheckboxItem
                disabled={!editing || !page}
                checked={grid.shown}
                onCheckedChange={(shown) => setGrid({ shown })}
                closeOnClick
              >
                {t('menu.grid')}
                <KeyShortcut shortcut='grid' />
              </MenubarCheckboxItem>
              {/* Photoshop snaps to the grid only while it shows. */}
              <MenubarCheckboxItem
                disabled={!editing || !page || !grid.shown}
                checked={grid.snap}
                onCheckedChange={(snap) => setGrid({ snap })}
                closeOnClick
              >
                {t('menu.snapToGrid')}
                <KeyShortcut shortcut='snap' />
              </MenubarCheckboxItem>
              <MenubarSeparator />
              <MenubarCheckboxItem
                disabled={!editing || !page}
                checked={historyOpen}
                onCheckedChange={setHistoryOpen}
                closeOnClick
              >
                {t('menu.history')}
              </MenubarCheckboxItem>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger>{t('menu.help')}</MenubarTrigger>
            <MenubarContent>
              <MenubarItem
                onClick={() =>
                  void openUrl('https://github.com/paconaranjo/ComicEditor').catch(() => undefined)
                }
              >
                {t('menu.github')}
              </MenubarItem>
              <MenubarItem
                onClick={() => void openUrl('https://discord.gg/db5KnqSPk').catch(() => undefined)}
              >
                {t('menu.discord')}
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem onClick={() => void sendFeedback().catch(() => undefined)}>
                {t('menu.feedback')}
              </MenubarItem>
              <MenubarSeparator />
              <MenubarItem onClick={() => void askUpdate()}>{t('menu.checkUpdates')}</MenubarItem>
              <MenubarItem onClick={() => setAboutOpen(true)}>{t('menu.about')}</MenubarItem>
            </MenubarContent>
          </MenubarMenu>
        </Menubar>

        <div className='min-w-0 flex-1' />
        <div className='pointer-events-none absolute inset-y-0 left-1/2 flex max-w-[40vw] min-w-16 -translate-x-1/2 items-center justify-center px-3 text-[11px] text-muted-foreground select-none'>
          {project ? (
            <span className='truncate'>
              <span className='font-medium text-foreground'>{project.name}</span>
              {page && (
                <>
                  <span className='mx-2'>/</span>
                  <span>{t('navigator.pageNumber', { number: pageNumber })}</span>
                </>
              )}
            </span>
          ) : (
            <span>ComicEditor</span>
          )}
        </div>

        {project && !settingsOpen && (
          <ToggleGroup
            value={[reading ? 'read' : 'edit']}
            onValueChange={([next]) => next && setReading(next === 'read')}
            aria-label={t('reader.mode')}
            className='relative z-10 mr-2 shrink-0 rounded-md border border-input bg-background p-0.5'
          >
            {(
              [
                ['read', BookOpen, t('reader.read')],
                ['edit', PenLine, t('reader.edit')],
              ] as const
            ).map(([value, Icon, label]) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className='h-6 gap-1 px-2 text-[10px] text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground hover:aria-pressed:bg-primary/90'
              >
                <Icon className='size-3' />
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {!macOS && <WindowControls />}
      </header>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
      {update && <UpdateDialog state={update} open={updateOpen} onOpenChange={setUpdateOpen} />}
      {exportOptions && (
        <ExportDialog
          options={exportOptions}
          open={exportOpen}
          onOpenChange={setExportOpen}
          onReplacing={askReplace}
          onGuard={guardExport}
        />
      )}
      {replacing && (
        <ReplaceDialog replacing={replacing} open={replaceOpen} onOpenChange={setReplaceOpen} />
      )}
      {opacityExport && (
        <OpacityDialog pending={opacityExport} open={opacityOpen} onOpenChange={setOpacityOpen} />
      )}
    </>
  )
}

type ExportLabel = 'menu.export' | 'menu.exportSelected'

/** An export held by blocks under full opacity, with the run it would make. */
type OpacityExport = {
  affected: { page: PageId; pageNumber: number; id: LayerId; number: string; opacity: number }[]
  psd: boolean
  run: () => void
}

type GuardExport = (pages: PageId[] | null, format: ExportFormat, run: () => void) => Promise<void>

/** An export whose options its dialog asks for. */
type ExportOptions = {
  label: ExportLabel
  pages: PageId[] | null
  format: 'jpeg' | 'webp' | 'avif' | 'jxl' | 'cbz'
}

const imageNames = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', avif: 'AVIF', jxl: 'JPEG XL' } as const

/** An export a folder holding its files stopped, to run again into `destination`, replacing them. */
type Replacing = {
  label: ExportLabel
  pages: PageId[] | null
  format: ExportFormat
  destination: string
}

/** Runs an export under `label`, handing `onReplacing` one a folder holding its files stopped. */
function useExport(label: ExportLabel, onReplacing: (replacing: Replacing) => void) {
  return useCommand(
    ['export', label],
    async (pages: PageId[] | null, format: ExportFormat) => {
      const destination = await commands.export(pages, format, null)
      if (destination !== null) onReplacing({ label, pages, format, destination })
    },
    label,
  )
}

/** The formats the pages go out in, all of them when `pages` is null. JPEG, WebP, AVIF, JPEG XL,
 * and CBZ ask for their options first. One export runs at a time. */
function ExportMenu({
  label,
  pages,
  disabled,
  onOptions,
  onReplacing,
  onGuard,
}: {
  label: ExportLabel
  pages: PageId[] | null
  disabled: boolean
  onOptions: (options: ExportOptions) => void
  onReplacing: (replacing: Replacing) => void
  onGuard: GuardExport
}) {
  const { t } = useTranslation()
  const { run, busy } = useExport(label, onReplacing)
  const exporting = useIsMutating({ mutationKey: ['export'] }) > 0
  const formats = [
    ['PNG', () => void onGuard(pages, { images: 'png' }, () => run(pages, { images: 'png' }))],
    ['JPEG', () => onOptions({ label, pages, format: 'jpeg' })],
    ['WebP', () => onOptions({ label, pages, format: 'webp' })],
    ['AVIF', () => onOptions({ label, pages, format: 'avif' })],
    ['JPEG XL', () => onOptions({ label, pages, format: 'jxl' })],
    [
      'PSD',
      () => {
        const format: ExportFormat = {
          psd: {
            background: t('psd.background'),
            color: t('psd.color'),
            cleanup: t('psd.cleanup'),
            outline: t('psd.outline'),
            panel: t('psd.panel'),
            balloon: t('psd.balloon'),
            caption: t('psd.caption'),
            sfx: t('psd.sfx'),
            text: t('psd.text'),
          },
        }
        void onGuard(pages, format, () => run(pages, format))
      },
    ],
    ['CBZ', () => onOptions({ label, pages, format: 'cbz' })],
    ['PDF', () => void onGuard(pages, 'pdf', () => run(pages, 'pdf'))],
  ] as const

  return (
    <MenubarSub>
      <MenubarSubTrigger disabled={disabled || exporting} aria-busy={busy}>
        {busy && <LoaderCircle className='animate-spin' aria-hidden='true' />}
        {t(label)}
      </MenubarSubTrigger>
      <MenubarSubContent>
        {formats.map(([name, choose]) => (
          <MenubarItem key={name} disabled={exporting} onClick={choose}>
            {name}…
          </MenubarItem>
        ))}
      </MenubarSubContent>
    </MenubarSub>
  )
}

/** An export's options before its destination, as Photoshop's Export As asks for them: a CBZ's
 * image format, and the quality of a format that loses some, where JPEG XL's 100 is lossless. They
 * stay as last set while the app runs. */
function ExportDialog({
  options,
  open,
  onOpenChange,
  onReplacing,
  onGuard,
}: {
  options: ExportOptions
  open: boolean
  onOpenChange: (open: boolean) => void
  onReplacing: (replacing: Replacing) => void
  onGuard: GuardExport
}) {
  const { t } = useTranslation()
  const { run } = useExport(options.label, onReplacing)
  const [cbz, setCbz] = useState<keyof typeof imageNames>('png')
  const [quality, setQuality] = useState(90)
  const image = options.format === 'cbz' ? cbz : options.format
  const format: ImageFormat =
    image === 'png'
      ? 'png'
      : image === 'jpeg'
        ? { jpeg: { quality } }
        : image === 'webp'
          ? { webp: { quality } }
          : image === 'avif'
            ? { avif: { quality } }
            : { jxl: { quality } }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-xs'>
        <DialogHeader>
          <DialogTitle>
            {t('export.title', {
              format: options.format === 'cbz' ? 'CBZ' : imageNames[options.format],
            })}
          </DialogTitle>
        </DialogHeader>
        <div className='grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 text-[12px]'>
          {options.format === 'cbz' && (
            <>
              <span className='text-muted-foreground'>{t('export.imageFormat')}</span>
              <Choice
                value={cbz}
                choices={imageNames}
                label={t('export.imageFormat')}
                onChange={setCbz}
              />
            </>
          )}
          {image !== 'png' && (
            <>
              <span className='text-muted-foreground'>{t('export.quality')}</span>
              <div className='flex min-w-0 items-center gap-3'>
                <Slider
                  aria-label={t('export.quality')}
                  min={1}
                  max={100}
                  step={1}
                  value={quality}
                  onValueChange={setQuality}
                />
                <span className='w-6 shrink-0 text-right tabular-nums'>{quality}</span>
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant='outline' onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => {
              onOpenChange(false)
              const chosen: ExportFormat =
                options.format === 'cbz' ? { cbz: format } : { images: format }
              void onGuard(options.pages, chosen, () => run(options.pages, chosen))
            }}
          >
            {t('export.export')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Asks before exporting blocks under full opacity, which the export would
 * draw semitransparent: export as it is, or go back to the first affected
 * block in Story. A PSD keeps the opacity on its folder, recoverable in
 * Photoshop, and the dialog says so instead. */
function OpacityDialog({
  pending,
  open,
  onOpenChange,
}: {
  pending: OpacityExport
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const goBack = async () => {
    onOpenChange(false)
    const first = pending.affected[0]
    if (!first) return
    const { selectPages, selectLayers } = useKoharuStore.getState()
    selectPages([first.page])
    selectLayers([])
    await commands.show(first.page, null).catch(() => undefined)
    selectLayers([first.id])
  }
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('export.opacityTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(pending.psd ? 'export.opacityPsd' : 'export.opacityDescription', {
              count: pending.affected.length,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className='max-h-40 overflow-auto text-[12px] text-muted-foreground'>
          {pending.affected.slice(0, 12).map((block) => (
            <li key={block.id}>
              {t('export.opacityBlock', {
                page: block.pageNumber,
                number: block.number,
                opacity: Math.round(block.opacity * 100),
              })}
            </li>
          ))}
          {pending.affected.length > 12 && (
            <li>{t('export.opacityMore', { count: pending.affected.length - 12 })}</li>
          )}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => void goBack()}>
            {t('export.opacityBack')}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onOpenChange(false)
              pending.run()
            }}
          >
            {t('export.opacityExportAnyway')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Asks before an export replaces the files a folder holds, as Lightroom's export asks what to do
 * with existing files. */
function ReplaceDialog({
  replacing,
  open,
  onOpenChange,
}: {
  replacing: Replacing
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const { run } = useCommand(['export', replacing.label], commands.export, replacing.label)

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('export.replaceTitle')}</AlertDialogTitle>
          <AlertDialogDescription className='wrap-anywhere'>
            {t('export.replaceDescription', { folder: replacing.destination })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onOpenChange(false)
              run(replacing.pages, replacing.format, replacing.destination)
            }}
          >
            {t('export.replace')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** A shortcut's key as the user set it, named by what the user's layout types on it; the menu
 * mounts it as it opens, which reads the layout again. */
function KeyShortcut({ shortcut }: { shortcut: Shortcut }) {
  return <MenubarShortcut>{useKeyboard().label(shortcut)}</MenubarShortcut>
}

function MenubarTrigger({ className, ...props }: ComponentProps<typeof UiMenubarTrigger>) {
  return (
    <UiMenubarTrigger
      className={cn(
        'h-6 px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-primary/10 hover:text-muted-foreground aria-expanded:bg-primary/10 aria-expanded:text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

type UpdateState =
  | { kind: 'checking' }
  | { kind: 'current'; current: string }
  | { kind: 'available'; release: Release }
  | { kind: 'signed'; update: SignedUpdate }
  | { kind: 'error' }

/** Help → Check for updates: the signed updater downloads and installs in
 * place when a signed manifest is published; otherwise the release page
 * opens, where the portable ZIP and the installer live. Nothing is
 * downloaded or installed without the user choosing it here. */
function UpdateDialog({
  state,
  open,
  onOpenChange,
}: {
  state: UpdateState
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const [installing, setInstalling] = useState<number | null>()
  const [installError, setInstallError] = useState(false)
  const install = async (update: SignedUpdate) => {
    setInstallError(false)
    setInstalling(null)
    try {
      await update.install(setInstalling)
    } catch {
      setInstalling(undefined)
      setInstallError(true)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-sm'>
        <DialogHeader>
          <DialogTitle>{t('updates.title')}</DialogTitle>
        </DialogHeader>
        <div className='grid gap-2 text-[12px]'>
          {state.kind === 'checking' && <p>{t('updates.checking')}</p>}
          {state.kind === 'current' && <p>{t('updates.current', { version: state.current })}</p>}
          {state.kind === 'error' && <p>{t('updates.error')}</p>}
          {state.kind === 'available' && (
            <>
              <p>{t('updates.available', { version: state.release.version })}</p>
              {state.release.notes && (
                <p className='max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground'>
                  {state.release.notes}
                </p>
              )}
            </>
          )}
          {state.kind === 'signed' && (
            <>
              <p>{t('updates.available', { version: state.update.version })}</p>
              {state.update.notes && (
                <p className='max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground'>
                  {state.update.notes}
                </p>
              )}
              {installing !== undefined && (
                <p>
                  {installing === null
                    ? t('updates.installing')
                    : t('updates.installingPercent', { percent: installing })}
                </p>
              )}
              {installError && <p>{t('updates.installError')}</p>}
            </>
          )}
        </div>
        <DialogFooter>
          <Button
            variant='outline'
            disabled={installing !== undefined}
            onClick={() => onOpenChange(false)}
          >
            {t('updates.later')}
          </Button>
          {state.kind === 'available' && (
            <Button
              onClick={() => {
                onOpenChange(false)
                void openUrl(state.release.url).catch(() => undefined)
              }}
            >
              {t('updates.open')}
            </Button>
          )}
          {state.kind === 'signed' && (
            <Button disabled={installing !== undefined} onClick={() => void install(state.update)}>
              {t('updates.install')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
