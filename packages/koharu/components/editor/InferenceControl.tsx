'use client'

import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Play,
  FileText,
  Settings,
  Sparkles,
  Square,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MenuPanel } from '@/components/controls/MenuPanel'
import { ModelPicker } from '@/components/controls/ModelPicker'
import { OutputPicker } from '@/components/controls/OutputPicker'
import { RestoreChain } from '@/components/controls/RestoreChain'
import { modelName, vendorOf } from '@/lib/models'
import { send, useModels, usePreferences, useProject, useSavePreferences } from '@/lib/queries'
import { setReference } from '@/lib/scene'
import { pipelineStages, useKoharuStore, type PipelineScope } from '@/lib/store'
import { languageName } from '@/lib/translation'
import {
  commands,
  type Model,
  type Preferences,
  type Stage,
  type TranslatorConfig,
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
import { Popover, PopoverContent, PopoverTrigger } from '@koharu/ui/components/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

type SelectorView = 'root' | 'model' | 'scope' | 'stages' | 'restore' | 'output'

export function InferenceControl({
  onRun,
  disabled,
}: {
  onRun: (scope: PipelineScope, stages: Stage[]) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const scope = useKoharuStore((state) => state.processingScope)
  const stages = useKoharuStore((state) => state.processingStages)
  const setScope = useKoharuStore((state) => state.setProcessingScope)
  const setStages = useKoharuStore((state) => state.setProcessingStages)
  const jobs = useKoharuStore((state) => state.jobs)
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const project = useProject().data
  const [confirmingOcrOnly, setConfirmingOcrOnly] = useState(false)
  const running = Object.values(jobs).find((job) => job.state === 'running') ?? null
  const unavailable = scope === 'selected-pages' && selectedPages.length === 0
  // OCR only reads blocks Detection already created. Running it without
  // Detection over pages that have no blocks yet would finish "done"
  // having read nothing on those pages, so that run asks first.
  const scopedPages =
    scope === 'selected-pages'
      ? (project?.pages.filter((page) => selectedPages.includes(page.id)) ?? [])
      : (project?.pages ?? [])
  const pagesWithoutBlocks = scopedPages.filter((page) => page.texts === 0).length
  const ocrWithoutDetection =
    stages.includes('recognize') && !stages.includes('detect') && pagesWithoutBlocks > 0
  const run = () => {
    if (ocrWithoutDetection) setConfirmingOcrOnly(true)
    else onRun(scope, stages)
  }
  const runWithDetection = () => {
    const withDetection = pipelineStages.filter(
      (stage) => stage === 'detect' || stages.includes(stage),
    )
    setStages(withDetection)
    setConfirmingOcrOnly(false)
    onRun(scope, withDetection)
  }

  return (
    <div className='flex items-center gap-1'>
      <RuntimeSelector
        scope={scope}
        stages={stages}
        selectionCount={selectedPages.length}
        running={Boolean(running)}
        onScopeChange={setScope}
        onStagesChange={setStages}
      />

      <Button
        type='button'
        size='sm'
        className={cn(
          'rounded-lg px-2.5 text-[11px]',
          !running && 'bg-primary/80 hover:bg-primary/90',
        )}
        disabled={(disabled || unavailable) && !running}
        aria-label={running ? t('inference.stopProcessing') : t('inference.runProcessing')}
        onClick={running ? () => send(commands.stopPipeline) : run}
      >
        {running ? <Square className='size-3 fill-current' /> : <Play className='size-3' />}
        <span>{running ? t('inference.stop') : t('inference.run')}</span>
      </Button>
      <AlertDialog open={confirmingOcrOnly} onOpenChange={setConfirmingOcrOnly}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('inference.ocrWithoutDetectionTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('inference.ocrWithoutDetectionDescription', { count: pagesWithoutBlocks })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant='outline'
              onClick={() => {
                setConfirmingOcrOnly(false)
                onRun(scope, stages)
              }}
            >
              {t('inference.ocrWithoutDetectionRunAnyway')}
            </AlertDialogAction>
            <AlertDialogAction onClick={runWithDetection}>
              {t('inference.ocrWithoutDetectionAddDetection')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function RuntimeSelector({
  scope,
  stages,
  selectionCount,
  running,
  onScopeChange,
  onStagesChange,
}: {
  scope: PipelineScope
  stages: Stage[]
  selectionCount: number
  running: boolean
  onScopeChange: (scope: PipelineScope) => void
  onStagesChange: (stages: Stage[]) => void
}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<SelectorView>('root')
  const preferences = usePreferences().data
  const models = useModels()
  const saveModel = useSavePreferences()
  const saveOutput = useSavePreferences()
  const saveRestore = useSavePreferences()
  const setSettingsOpen = useKoharuStore((state) => state.setSettingsOpen)
  const setReferenceOpen = useKoharuStore((state) => state.setReferenceOpen)
  const showPanel = useKoharuStore((state) => state.showPanel)
  const reference = useProject().data?.meta.reference ?? null
  const hasReference = reference != null
  const transferReady = (reference?.alignments?.length ?? 0) > 0
  const translator = preferences?.pipeline.translator ?? null
  const model = translator?.model || null
  const choices = availableModels(model, models.data ?? [])
  const modelLabel = model ? modelName(choices, model) : t('inference.noModel')
  const target = translator?.target
  const outputLabel = target ? languageName(target, i18n.language) : t('inference.notSet')

  /** The preferences with the translator's section changed. */
  const withTranslator = (preferences: Preferences, change: Partial<TranslatorConfig>) => ({
    ...preferences,
    pipeline: {
      ...preferences.pipeline,
      translator: { ...preferences.pipeline.translator, ...change },
    },
  })

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    setView('root')
    if (next) void models.refetch()
  }

  const chooseModel = (next: string) => {
    if (!preferences || saveModel.isPending) return
    if (next === model) {
      setView('root')
      return
    }
    saveModel.mutate(withTranslator(preferences, { model: next }))
  }

  const chooseScope = (next: PipelineScope) => {
    onScopeChange(next)
    setView('root')
  }

  const chooseOutput = (next: string) => {
    if (!preferences || saveOutput.isPending) return
    saveOutput.mutate(withTranslator(preferences, { target: next }))
  }

  /** Transcribe a whole volume: detection and OCR over the entire
   * project, with no translator (and no clean-up) in the run, so an
   * earlier volume can be read in its own language and exported with
   * balloon numbers to build the series glossary. */
  const transcribeVolume = () => {
    onScopeChange('project')
    onStagesChange(['detect', 'recognize'])
    setOpen(false)
  }

  const toggleStage = (stage: Stage) => {
    if (stages.includes(stage)) {
      if (stages.length > 1) onStagesChange(stages.filter((candidate) => candidate !== stage))
      return
    }
    onStagesChange(
      pipelineStages.filter((candidate) => candidate === stage || stages.includes(candidate)),
    )
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        type='button'
        aria-label={t('inference.selector')}
        className={cn(
          'flex h-7 max-w-52 items-center gap-1.5 rounded-lg bg-foreground/[0.05] px-2 text-[10px] text-muted-foreground transition-colors outline-none hover:bg-primary/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/25 data-open:bg-primary/10 data-open:text-foreground',
          running && 'text-foreground',
        )}
      >
        {running ? (
          <Sparkles className='size-3 shrink-0 text-primary' />
        ) : (
          <Bot className='size-3 shrink-0 text-primary' />
        )}
        <span className='min-w-0 truncate'>{modelLabel}</span>
        <ChevronDown className='size-3 shrink-0' />
      </PopoverTrigger>

      <PopoverContent align='start' sideOffset={4} className='w-64 gap-0 overflow-hidden p-1'>
        {view === 'root' && (
          <div className='grid gap-0.5' aria-label={t('inference.shortcuts')}>
            <SelectorRow
              label={t('inference.model')}
              value={modelLabel}
              onClick={() => setView('model')}
            />
            <SelectorRow
              label={t('inference.scope')}
              value={t(`inference.scopeShort.${scope}`)}
              onClick={() => setView('scope')}
            />
            <SelectorRow
              label={t('inference.stages')}
              value={
                stages.length === 1
                  ? t(`phase.${stages[0]}`)
                  : t('inference.stageCount', { count: stages.length })
              }
              onClick={() => setView('stages')}
            />
            <SelectorRow
              label={t('phase.restore')}
              value={t(
                `restore.presets.${preferences?.pipeline.restorer?.preset ?? 'clean-scale-comic'}`,
              )}
              onClick={() => setView('restore')}
            />
            <SelectorRow
              label={t('reference.transfer')}
              value={
                !hasReference
                  ? t('reference.none')
                  : reference.enabled
                    ? t('reference.enabled')
                    : t('reference.disabled')
              }
              onClick={() => {
                setOpen(false)
                setReferenceOpen(true)
                showPanel('reference')
              }}
            />
            <SelectorRow
              label={t('inference.output')}
              value={outputLabel}
              onClick={() => setView('output')}
            />
            <div className='my-1 border-t border-border/70' />
            <Button
              type='button'
              variant='ghost'
              size='sm'
              aria-label={t('inference.transcribeVolume')}
              className='h-auto min-h-9 justify-start gap-2 rounded-md px-2 py-1 text-left font-normal hover:bg-primary/10'
              onClick={transcribeVolume}
            >
              <FileText className='size-3.5 shrink-0' />
              <span className='min-w-0 flex-1'>
                <span className='block text-[11px]'>{t('inference.transcribeVolume')}</span>
                <span className='block text-[9px] text-muted-foreground'>
                  {t('inference.transcribeVolumeDetail')}
                </span>
              </span>
            </Button>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-7 justify-start gap-2 rounded-md px-2 text-[11px] font-normal text-muted-foreground hover:bg-primary/10 hover:text-foreground'
              onClick={() => {
                setOpen(false)
                setSettingsOpen(true)
              }}
            >
              <Settings className='size-3.5' /> {t('menu.settings')}
            </Button>
          </div>
        )}

        {view === 'model' && (
          <ModelPicker
            value={model}
            models={choices}
            targetLanguage={target}
            loading={models.isFetching}
            disabled={running || saveModel.isPending}
            onBack={() => setView('root')}
            onSelect={chooseModel}
          />
        )}

        {view === 'scope' && (
          <MenuPanel title={t('inference.scope')} onBack={() => setView('root')}>
            <div className='grid min-w-0 gap-0.5'>
              <SelectorOption
                value='selected-pages'
                label={t('inference.selectedPages')}
                detail={
                  selectionCount
                    ? t('inference.selectedCount', { count: selectionCount })
                    : t('inference.selectPagesFirst')
                }
                selected={scope === 'selected-pages'}
                disabled={selectionCount === 0}
                onSelect={chooseScope}
              />
              <SelectorOption
                value='project'
                label={t('inference.entireProject')}
                detail={t('inference.entireProjectDescription')}
                selected={scope === 'project'}
                onSelect={chooseScope}
              />
            </div>
          </MenuPanel>
        )}

        {view === 'stages' && (
          <MenuPanel title={t('inference.pipelineStages')} onBack={() => setView('root')}>
            <div className='grid max-h-[70vh] min-w-0 gap-0.5 overflow-x-hidden overflow-y-auto pr-1'>
              {pipelineStages.map((stage) => (
                <SelectorOption
                  key={stage}
                  value={stage}
                  label={t(`phase.${stage}`)}
                  detail={t(`phaseShortDescription.${stage}`)}
                  tooltip={t(`phaseDescription.${stage}`)}
                  selected={stages.includes(stage)}
                  onSelect={toggleStage}
                />
              ))}
              <SelectorOption
                value='transfer'
                label={t('reference.transfer')}
                detail={t('reference.stageShort')}
                tooltip={transferReady ? t('reference.stageHint') : t('reference.stageOff')}
                selected={reference?.enabled ?? false}
                disabled={!transferReady && !(reference?.enabled ?? false)}
                onSelect={() => {
                  if (reference) {
                    send(setReference, { ...reference, enabled: !(reference.enabled ?? false) })
                  }
                }}
              />
            </div>
          </MenuPanel>
        )}

        {view === 'restore' && preferences && (
          <MenuPanel title={t('phase.restore')} onBack={() => setView('root')}>
            <div className='max-h-[70vh] overflow-y-auto pr-1'>
              <RestoreChain
                value={preferences.pipeline.restorer ?? {}}
                disabled={running || saveRestore.isPending}
                onChange={(restorer) =>
                  saveRestore.mutate({
                    ...preferences,
                    pipeline: { ...preferences.pipeline, restorer },
                  })
                }
              />
            </div>
          </MenuPanel>
        )}

        {view === 'output' && translator && (
          <OutputPicker
            targetLanguage={translator.target ?? 'es'}
            disabled={running}
            saving={saveOutput.isPending}
            onBack={() => setView('root')}
            onChange={chooseOutput}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

function SelectorRow({
  label,
  value,
  onClick,
}: {
  label: string
  value: string
  onClick: () => void
}) {
  return (
    <Button
      type='button'
      variant='ghost'
      size='sm'
      aria-label={`${label} ${value}`}
      className='h-7 min-w-0 justify-start gap-3 overflow-hidden rounded-md px-2 text-[11px] font-normal hover:bg-primary/10'
      onClick={onClick}
    >
      <span className='shrink-0'>{label}</span>
      <span className='ml-auto min-w-0 flex-1 truncate text-right text-muted-foreground'>
        {value}
      </span>
      <ChevronRight className='size-3.5 shrink-0 text-muted-foreground' />
    </Button>
  )
}

function SelectorOption<Value extends string>({
  value,
  label,
  detail,
  tooltip,
  selected,
  disabled = false,
  onSelect,
}: {
  value: Value
  label: string
  detail: string
  tooltip?: string
  selected: boolean
  disabled?: boolean
  onSelect: (value: Value) => void
}) {
  const option = (
    <Button
      type='button'
      variant='ghost'
      aria-label={tooltip ? `${label}. ${tooltip}` : undefined}
      aria-pressed={selected}
      aria-disabled={disabled || undefined}
      disabled={disabled && !tooltip}
      className={cn(
        'h-auto min-h-9 w-full max-w-full min-w-0 justify-start gap-2 rounded-lg px-2 py-1 text-left font-normal whitespace-normal hover:bg-primary/10',
        selected && 'bg-primary/10 text-foreground',
        disabled && tooltip && 'cursor-not-allowed opacity-50 hover:bg-transparent',
      )}
      onClick={() => {
        if (!disabled) onSelect(value)
      }}
    >
      <span className='min-w-0 flex-1'>
        <span className='block text-[11px] leading-tight break-words'>{label}</span>
        <span className='block text-[9px] leading-tight break-words text-muted-foreground'>
          {detail}
        </span>
      </span>
      <span
        aria-hidden='true'
        className={cn(
          'grid size-4 shrink-0 place-items-center text-primary opacity-0 transition-opacity',
          selected && 'opacity-100',
        )}
      >
        <Check className='size-3.5' />
      </span>
    </Button>
  )
  if (!tooltip) return option
  return (
    <Tooltip>
      <TooltipTrigger render={option} />
      <TooltipContent side='right' align='start' className='max-w-56 text-left leading-snug'>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** The models to pick from, with the one the preferences hold first when the list lacks it. */
function availableModels(selected: string | null, models: Model[]): Model[] {
  if (!selected || models.some((model) => model.reference === selected)) return models
  return [
    {
      reference: selected,
      name: selected,
      vendor: vendorOf(selected),
      images: false,
      tools: false,
    },
    ...models,
  ]
}
