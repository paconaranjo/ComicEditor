'use client'

import {
  ArrowLeft,
  ArrowRight,
  Blend,
  CaseSensitive,
  Check,
  Expand,
  Gem,
  GripVertical,
  MessageCircleDashed,
  MessageSquare,
  RotateCcw,
  RotateCw,
  Scale,
  Spline,
  Sparkles,
  Type,
  Waves,
  WrapText,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useKoharuStore } from '@/lib/store'
import {
  addTypeBarTool,
  moveTypeBarTool,
  removeTypeBarTool,
  resetTypeBarProfile,
  sanitizeTypeBarGroups,
  typeBarCatalog,
  typeBarProfiles,
  type TypeBarProfile,
  type TypeBarTool,
} from '@/lib/typeBar'
import { cn } from '@koharu/ui/lib/utils'

/** The locale key naming a tool, reusing the bar's own labels where one
 * already exists. */
export const typeBarToolNameKey = {
  case: 'inspector.case',
  fit: 'inspector.fitBalloon',
  hyphenation: 'inspector.hyphenation',
  blockType: 'inspector.blockType',
  direction: 'inspector.textDirection',
  orientation: 'inspector.orientation',
  ruby: 'inspector.ruby',
  emphasis: 'inspector.emphasis',
  balloonVectors: 'inspector.vectors.balloon',
  nodes: 'inspector.vectors.nodes',
  fineRotation: 'inspector.rotation.fine',
  curvedText: 'inspector.curve.title',
  opacity: 'inspector.opacity',
  contrast: 'story.contrast.button',
} as const satisfies Record<TypeBarTool, string>

const toolIcons: Record<TypeBarTool, LucideIcon> = {
  case: CaseSensitive,
  fit: Expand,
  hyphenation: WrapText,
  blockType: MessageSquare,
  direction: Type,
  orientation: Type,
  ruby: Gem,
  emphasis: Sparkles,
  balloonVectors: MessageCircleDashed,
  nodes: Spline,
  fineRotation: RotateCw,
  curvedText: Waves,
  opacity: Blend,
  contrast: Scale,
}

/** Occidental / Oriental / Especializada, as the approved mockup's
 * selector above the bar. */
export function TypeBarProfileSelector({
  profile,
  onChange,
}: {
  profile: TypeBarProfile
  onChange: (profile: TypeBarProfile) => void
}) {
  const { t } = useTranslation()
  return (
    <div
      role='group'
      aria-label={t('settings.appearance.typeBar.profile')}
      className='flex gap-px rounded-md border border-input bg-background p-px'
    >
      {typeBarProfiles.map((candidate) => (
        <button
          key={candidate}
          type='button'
          aria-pressed={profile === candidate}
          className={cn(
            'h-5 rounded-[calc(var(--radius-md)-2px)] px-1.5 text-[10px] text-muted-foreground hover:text-foreground',
            profile === candidate &&
              'bg-primary text-primary-foreground hover:text-primary-foreground',
          )}
          onClick={() => onChange(candidate)}
        >
          {t(`settings.appearance.typeBar.profiles.${candidate}`)}
        </button>
      ))}
    </div>
  )
}

/** Customizing one profile: its tools in order on the left (drag, or the
 * arrow buttons, to reorder; × takes one out, an empty group allowed),
 * the whole catalog on the right to add from without duplicating, mixing
 * profiles freely. The same panel under the bar and in Settings →
 * Appearance → Floating bar; every change saves at once. */
export function TypeBarCustomize({
  profile,
  onDone,
}: {
  profile: TypeBarProfile
  onDone?: () => void
}) {
  const { t } = useTranslation()
  const saved = useKoharuStore((state) => state.typeBarGroups)
  const setGroups = useKoharuStore((state) => state.setTypeBarGroups)
  const groups = sanitizeTypeBarGroups(saved)
  const tools = groups[profile]
  const [dragged, setDragged] = useState<number | null>(null)
  const name = (tool: TypeBarTool) => t(typeBarToolNameKey[tool])
  const button =
    'grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40'
  return (
    // Bounded on purpose: under the bar the panel sits in a `w-max` shell, so an
    // unbounded width stretches it to the catalog's unwrapped size, across the
    // canvas and the Script panel. Its columns scroll inside instead of
    // growing the panel's height.
    <div data-testid='type-bar-customize' className='w-full max-w-2xl min-w-72 text-[11px]'>
      <div className='mb-1.5 flex items-center justify-between gap-2'>
        <p className='font-semibold'>
          {t('settings.appearance.typeBar.customizeTitle', {
            profile: t(`settings.appearance.typeBar.profiles.${profile}`),
          })}
        </p>
        <div className='flex items-center gap-1'>
          <button
            type='button'
            className='flex h-5 items-center gap-1 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => setGroups(resetTypeBarProfile(groups, profile))}
          >
            <RotateCcw className='size-3' />
            {t('settings.appearance.typeBar.reset')}
          </button>
          {onDone && (
            <button
              type='button'
              className='h-5 rounded bg-primary px-1.5 text-primary-foreground hover:bg-primary/90'
              onClick={onDone}
            >
              {t('settings.appearance.typeBar.done')}
            </button>
          )}
        </div>
      </div>
      <div className='grid grid-cols-2 gap-3'>
        <div className='min-w-0'>
          <p className='mb-1 text-muted-foreground'>{t('settings.appearance.typeBar.inBar')}</p>
          {tools.length === 0 ? (
            <p className='rounded-md border border-dashed border-input px-2 py-2 text-muted-foreground'>
              {t('settings.appearance.typeBar.empty')}
            </p>
          ) : (
            <ul className='flex max-h-[50vh] flex-col gap-px overflow-y-auto pr-0.5'>
              {tools.map((tool, index) => {
                const Icon = toolIcons[tool]
                return (
                  <li
                    key={tool}
                    draggable
                    onDragStart={() => setDragged(index)}
                    onDragEnd={() => setDragged(null)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => {
                      if (dragged !== null) {
                        setGroups(moveTypeBarTool(groups, profile, dragged, index))
                      }
                      setDragged(null)
                    }}
                    className='flex items-center gap-1 rounded-md border border-input bg-background px-1 py-0.5'
                  >
                    <GripVertical className='size-3 shrink-0 cursor-grab text-muted-foreground' />
                    <Icon className='size-3.5 shrink-0 text-muted-foreground' />
                    <span className='min-w-0 flex-1 truncate'>{name(tool)}</span>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.moveLeft', { name: name(tool) })}
                      disabled={index === 0}
                      className={button}
                      onClick={() => setGroups(moveTypeBarTool(groups, profile, index, index - 1))}
                    >
                      <ArrowLeft className='size-3' />
                    </button>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.moveRight', { name: name(tool) })}
                      disabled={index === tools.length - 1}
                      className={button}
                      onClick={() => setGroups(moveTypeBarTool(groups, profile, index, index + 1))}
                    >
                      <ArrowRight className='size-3' />
                    </button>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.remove', { name: name(tool) })}
                      className={button}
                      onClick={() => setGroups(removeTypeBarTool(groups, profile, tool))}
                    >
                      <X className='size-3' />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className='min-w-0'>
          <p className='mb-1 text-muted-foreground'>{t('settings.appearance.typeBar.catalog')}</p>
          <div className='max-h-[50vh] overflow-y-auto pr-0.5'>
            {typeBarCatalog.map((group) => (
              <div key={group.profile} className='mb-1.5'>
                <p className='mb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase'>
                  {t(`settings.appearance.typeBar.profiles.${group.profile}`)}
                </p>
                <div className='flex flex-wrap gap-1'>
                  {group.tools.map((tool) => {
                    const Icon = toolIcons[tool]
                    const present = tools.includes(tool)
                    return (
                      <button
                        key={tool}
                        type='button'
                        aria-pressed={present}
                        disabled={present}
                        className={cn(
                          'flex h-5 items-center gap-1 rounded-md border border-input bg-background px-1.5 hover:bg-muted disabled:cursor-default disabled:opacity-60',
                          present && 'border-primary/50 text-primary',
                        )}
                        onClick={() => setGroups(addTypeBarTool(groups, profile, tool))}
                      >
                        {present ? <Check className='size-3' /> : <Icon className='size-3' />}
                        {name(tool)}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
