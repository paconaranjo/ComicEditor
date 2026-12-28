'use client'

import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Choice } from '@/components/controls/Choice'
import { FavoriteStar, ModelPicker, useModelFavorites } from '@/components/controls/ModelPicker'
import { RestoreChain } from '@/components/controls/RestoreChain'
import {
  NumberField,
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { detectors, inpainters, modelName, REASONING, recognizers, vendorOf } from '@/lib/models'
import { languageNames } from '@/lib/translation'
import { vendorName } from '@/lib/vendors'
import type {
  Detector,
  Inpainter,
  Model,
  PipelineConfig,
  Recognizer,
  TextCase,
  TranslatorConfig,
} from '@koharu/ipc/protocol'
import { Badge } from '@koharu/ui/components/badge'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@koharu/ui/components/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@koharu/ui/components/popover'
import { Switch } from '@koharu/ui/components/switch'
import { Textarea } from '@koharu/ui/components/textarea'

type StageName = 'detect' | 'recognize' | 'inpaint' | 'translate'

/** The `[pipeline]` stages in the order they run, a section each with its model first: the
 * detector with whether it keeps onomatopoeia, style detection, and its mask dilation and lettering
 * thresholds under Advanced, the recognizer, the inpainter with its prompt, and the translator with
 * its options. The recognizer and the translator each name a second model beside their own, the
 * one the story panel cross-checks a block's field with. */
export function PipelinePreferences({
  value,
  models,
  onChange,
}: {
  value: PipelineConfig
  models: Model[]
  onChange: (value: PipelineConfig) => void
}) {
  const { t } = useTranslation()
  const detector = value.detector ?? {}
  const recognizer = value.recognizer ?? {}
  const inpainter = value.inpainter ?? {}
  const translator = value.translator ?? {}

  return (
    <PreferencePage
      title={t('settings.pipeline.title')}
      description={t('settings.pipeline.description')}
    >
      <PreferenceSection
        title={t('settings.pipeline.stages.restore.title')}
        description={t('settings.pipeline.stages.restore.description')}
      >
        <div className='py-3.5'>
          <RestoreChain
            value={value.restorer ?? {}}
            onChange={(restorer) => onChange({ ...value, restorer })}
          />
        </div>
      </PreferenceSection>
      <Stage
        stage='detect'
        model={
          <>
            <ModelSelect
              stage='detect'
              value={detector.model ?? 'koharu-layout-highres'}
              names={detectors}
              onChange={(model) => onChange({ ...value, detector: { ...detector, model } })}
            />
            {detector.model && detector.model !== 'koharu-layout-highres' && (
              <p className='pt-1.5 text-[11px] leading-4 text-muted-foreground'>
                {t('settings.pipeline.options.detectorWesternNote')}
              </p>
            )}
          </>
        }
      >
        <PreferenceRow
          title={t('settings.pipeline.options.onomatopoeia')}
          description={t('settings.pipeline.options.onomatopoeiaDescription')}
        >
          <Switch
            aria-label={t('settings.pipeline.options.onomatopoeia')}
            checked={detector.onomatopoeia ?? false}
            onCheckedChange={(onomatopoeia) =>
              onChange({ ...value, detector: { ...detector, onomatopoeia } })
            }
          />
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.pipeline.options.style')}
          description={t('settings.pipeline.options.styleDescription')}
        >
          <Switch
            aria-label={t('settings.pipeline.options.style')}
            checked={detector.style ?? false}
            onCheckedChange={(style) => onChange({ ...value, detector: { ...detector, style } })}
          />
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.pipeline.options.readingOrder')}
          description={t('settings.pipeline.options.readingOrderDescription')}
        >
          <Choice
            value={detector.reading_order ?? 'western'}
            choices={{
              manga: t('settings.pipeline.options.readingOrderManga'),
              western: t('settings.pipeline.options.readingOrderWestern'),
            }}
            label={t('settings.pipeline.options.readingOrder')}
            onChange={(reading_order) =>
              onChange({ ...value, detector: { ...detector, reading_order } })
            }
          />
        </PreferenceRow>
        <Collapsible>
          <CollapsibleTrigger className='group flex w-full items-center gap-1.5 py-3.5 text-[12px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground'>
            <ChevronRight className='size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-90' />
            {t('settings.pipeline.advanced')}
          </CollapsibleTrigger>
          <CollapsibleContent className='divide-y divide-border border-t border-border'>
            <PreferenceRow
              title={t('settings.pipeline.options.dilation')}
              description={t('settings.pipeline.options.dilationDescription')}
            >
              {/* As wide as a threshold, which it sits over. */}
              <div className='grid grid-cols-2 gap-2'>
                <NumberField
                  label={t('settings.pipeline.options.dilationPixels')}
                  value={detector.dilation ?? null}
                  min={0}
                  max={255}
                  step={1}
                  integer
                  placeholder={t('model.default')}
                  onChange={(dilation) =>
                    onChange({ ...value, detector: { ...detector, dilation } })
                  }
                />
              </div>
            </PreferenceRow>
            <PreferenceRow title={t('settings.pipeline.thresholds')} align='start'>
              <div className='grid grid-cols-2 gap-2'>
                {(['text', 'onomatopoeia'] as const).map((kind) => (
                  <NumberField
                    key={kind}
                    label={t(`settings.pipeline.options.${kind}Threshold`)}
                    value={detector.thresholds?.[kind] ?? null}
                    min={0}
                    max={1}
                    step={0.05}
                    placeholder={t('model.default')}
                    onChange={(next) =>
                      onChange({
                        ...value,
                        detector: {
                          ...detector,
                          thresholds: { ...detector.thresholds, [kind]: next },
                        },
                      })
                    }
                  />
                ))}
              </div>
            </PreferenceRow>
          </CollapsibleContent>
        </Collapsible>
      </Stage>
      <Stage
        stage='recognize'
        model={
          <ModelSelect
            stage='recognize'
            value={recognizer.model ?? 'rapid-ocr'}
            names={recognizers}
            onChange={(model: Recognizer) =>
              onChange({ ...value, recognizer: { ...recognizer, model } })
            }
          />
        }
      >
        <PreferenceRow
          title={t('settings.pipeline.contrastModel')}
          description={t('settings.pipeline.contrastRecognizerDescription')}
        >
          <ModelSelect
            stage='recognize'
            value={recognizer.contrast ?? null}
            names={recognizers}
            label={t('settings.pipeline.contrastModel')}
            placeholder={t('inference.noModel')}
            onChange={(contrast: Recognizer) =>
              onChange({ ...value, recognizer: { ...recognizer, contrast } })
            }
          />
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.pipeline.options.textCase')}
          description={t('settings.pipeline.options.textCaseDescription')}
        >
          <TextCaseChoice
            value={recognizer.case}
            onChange={(textCase) =>
              onChange({ ...value, recognizer: { ...recognizer, case: textCase } })
            }
          />
        </PreferenceRow>
      </Stage>
      <Stage
        stage='inpaint'
        model={
          <ModelSelect
            stage='inpaint'
            value={inpainter.model ?? 'lama'}
            names={inpainters}
            onChange={(model: Inpainter) =>
              onChange({ ...value, inpainter: { ...inpainter, model } })
            }
          />
        }
      >
        <PreferenceRow
          title={t('settings.pipeline.options.prompt')}
          description={t('settings.pipeline.options.promptDescription')}
          align='start'
        >
          <TextBox
            label={t('settings.pipeline.options.prompt')}
            value={inpainter.prompt ?? ''}
            onChange={(prompt) => onChange({ ...value, inpainter: { ...inpainter, prompt } })}
          />
        </PreferenceRow>
      </Stage>
      <Stage
        stage='translate'
        model={
          <TranslatorModel
            value={translator.model ?? ''}
            models={models}
            targetLanguage={translator.target ?? 'es'}
            label={t('settings.pipeline.modelLabel', {
              stage: t('settings.pipeline.stages.translate.title'),
            })}
            onChange={(model) => onChange({ ...value, translator: { ...translator, model } })}
          />
        }
      >
        <PreferenceRow
          title={t('settings.pipeline.contrastModel')}
          description={t('settings.pipeline.contrastTranslatorDescription')}
        >
          <TranslatorModel
            value={translator.contrast ?? ''}
            models={models}
            targetLanguage={translator.target ?? 'es'}
            label={t('settings.pipeline.contrastModel')}
            onChange={(contrast) => onChange({ ...value, translator: { ...translator, contrast } })}
          />
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.pipeline.options.textCase')}
          description={t('settings.pipeline.options.textCaseDescription')}
        >
          <TextCaseChoice
            value={translator.case}
            onChange={(textCase) =>
              onChange({ ...value, translator: { ...translator, case: textCase } })
            }
          />
        </PreferenceRow>
        <TranslatorOptions
          value={translator}
          onChange={(next) => onChange({ ...value, translator: next })}
        />
      </Stage>
    </PreferencePage>
  )
}

/** The case a stage settles every text it writes in, or none: the
 * automatic half of the type bar's AA, for the recognizer's readings
 * and the translator's translations alike. */
function TextCaseChoice({
  value,
  onChange,
}: {
  value: TextCase | undefined
  onChange: (value: TextCase | undefined) => void
}) {
  const { t } = useTranslation()
  return (
    <Choice
      value={value ?? 'none'}
      choices={{
        none: t('settings.pipeline.options.textCaseNone'),
        uppercase: t('settings.pipeline.options.textCaseUppercase'),
        sentence: t('settings.pipeline.options.textCaseSentence'),
      }}
      label={t('settings.pipeline.options.textCase')}
      onChange={(next) => onChange(next === 'none' ? undefined : next)}
    />
  )
}

/** A stage's section: what it does, its model, then its options. */
function Stage({
  stage,
  model,
  children,
}: {
  stage: StageName
  model: ReactNode
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <PreferenceSection
      title={t(`settings.pipeline.stages.${stage}.title`)}
      description={t(`settings.pipeline.stages.${stage}.description`)}
    >
      <PreferenceRow title={t('settings.pipeline.model')}>{model}</PreferenceRow>
      {children}
    </PreferenceSection>
  )
}

/** A stage's model from its short list, the starred favorites first under their heading, as the
 * translator's picker orders its own. A row's star favorites it without picking it. A cross-check
 * model none has chosen yet reads as its placeholder instead of a name. */
function ModelSelect<Model extends Detector | Recognizer | Inpainter>({
  stage,
  value,
  names,
  label,
  placeholder,
  onChange,
}: {
  stage: Exclude<StageName, 'translate'>
  value: Model | null
  names: Record<Model, string>
  label?: string
  placeholder?: string
  onChange: (model: Model) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [favorites, toggle] = useModelFavorites(stage)
  const entries = Object.entries(names) as [Model, string][]
  const starred = favorites.flatMap((favorite) => entries.filter(([model]) => model === favorite))
  const rest = entries.filter(([model]) => !favorites.includes(model))
  const row = ([model, name]: [Model, string]) => (
    <div key={model} className='flex items-center gap-1'>
      <button
        type='button'
        aria-label={name}
        aria-current={model === value || undefined}
        className='flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-0.5 text-left text-[11px] transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground'
        onClick={() => {
          onChange(model)
          setOpen(false)
        }}
      >
        <span className='min-w-0 flex-1 wrap-anywhere'>{name}</span>
        {model === value && <Check className='size-3.5 shrink-0' />}
      </button>
      <FavoriteStar
        name={name}
        favorite={favorites.includes(model)}
        onToggle={() => toggle(model)}
      />
    </div>
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type='button'
        aria-label={
          label ??
          t('settings.pipeline.modelLabel', {
            stage: t(`settings.pipeline.stages.${stage}.title`),
          })
        }
        className='flex min-h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-2.5 py-1 text-[11px] transition-colors outline-none hover:bg-foreground/[0.03] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'
      >
        <span className='min-w-0 text-left wrap-anywhere'>
          {value ? names[value] : placeholder}
        </span>
        <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
      </PopoverTrigger>
      <PopoverContent
        align='start'
        sideOffset={4}
        className='w-(--anchor-width) min-w-64 gap-0 overflow-hidden p-1'
      >
        {starred.length > 0 && (
          <>
            <div className='flex h-6 items-end truncate px-2 pb-0.5 text-[10px] text-muted-foreground'>
              {t('modelPicker.favorites')}
            </div>
            {starred.map(row)}
          </>
        )}
        {rest.map(row)}
      </PopoverContent>
    </Popover>
  )
}

/** The translator's model, any provider's, labelled with where it runs. */
function TranslatorModel({
  value,
  models,
  targetLanguage,
  label,
  onChange,
}: {
  value: string
  models: Model[]
  targetLanguage: string
  label: string
  onChange: (model: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type='button'
        aria-label={label}
        className='flex min-h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-2.5 py-1 text-[11px] transition-colors outline-none hover:bg-foreground/[0.03] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'
      >
        <span className='flex min-w-0 flex-1 items-center gap-2 text-left'>
          {value && (
            <Badge variant='outline' className='shrink-0 px-1.5 py-0 text-[9px] font-medium'>
              {vendorName(vendorOf(value), t)}
            </Badge>
          )}
          <span className='min-w-0 wrap-anywhere'>
            {modelName(models, value) || t('inference.noModel')}
          </span>
        </span>
        <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
      </PopoverTrigger>
      <PopoverContent
        align='start'
        sideOffset={4}
        className='w-(--anchor-width) min-w-64 gap-0 overflow-hidden p-1'
      >
        <ModelPicker
          value={value}
          models={models}
          targetLanguage={targetLanguage}
          onSelect={(reference) => {
            onChange(reference)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** The translator's options under `[pipeline.translator]`, as rows of its section: whether the
 * model sees each page, how much it reasons, the target language, and the user's instructions,
 * which Koharu adds to its own fixed system prompt. */
function TranslatorOptions({
  value,
  onChange,
}: {
  value: TranslatorConfig
  onChange: (value: TranslatorConfig) => void
}) {
  const { t, i18n } = useTranslation()
  const languageChoices = useMemo(() => languageNames(i18n.language), [i18n.language])
  const reasoning = value.reasoning ?? 'default'

  return (
    <>
      <PreferenceRow
        title={t('settings.pipeline.translator.vision')}
        description={t('settings.pipeline.translator.visionDescription')}
      >
        <Switch
          aria-label={t('settings.pipeline.translator.vision')}
          checked={value.vision ?? false}
          onCheckedChange={(vision) => onChange({ ...value, vision })}
        />
      </PreferenceRow>
      <PreferenceRow
        title={t('settings.pipeline.translator.reasoning')}
        description={t('settings.pipeline.translator.reasoningDescription')}
      >
        <Choice
          value={reasoning}
          choices={Object.fromEntries([
            ['default', t('inference.providerDefault')],
            ...REASONING.map((level) => [level, t(`reasoning.${level}`)]),
          ])}
          label={t('settings.pipeline.translator.reasoning')}
          onChange={(level) =>
            onChange({ ...value, reasoning: level === 'default' ? null : level })
          }
        />
      </PreferenceRow>
      <PreferenceRow
        title={t('model.targetLanguage')}
        description={t('settings.pipeline.translator.targetLanguageDescription')}
      >
        <Choice
          value={value.target ?? 'es'}
          choices={languageChoices}
          label={t('model.targetLanguage')}
          onChange={(target) => onChange({ ...value, target })}
        />
      </PreferenceRow>
      <PreferenceRow
        title={t('settings.pipeline.translator.instructions')}
        description={t('settings.pipeline.translator.instructionsDescription')}
        align='start'
      >
        <TextBox
          label={t('settings.pipeline.translator.instructions')}
          value={value.instructions ?? ''}
          onChange={(instructions) => onChange({ ...value, instructions })}
        />
      </PreferenceRow>
    </>
  )
}

/** A text box that holds what's typed itself. The preferences show an edit a tick later, and a box
 * waiting for them would put the older text back after each keystroke, ending the input method's
 * composition. */
function TextBox({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  return (
    <Textarea
      aria-label={label}
      value={draft}
      className='min-h-28 resize-none text-[12px] leading-5'
      onChange={(event) => {
        setDraft(event.currentTarget.value)
        onChange(event.currentTarget.value)
      }}
    />
  )
}
