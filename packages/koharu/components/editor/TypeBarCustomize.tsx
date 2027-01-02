'use client'

import {
  ArrowLeft,
  ArrowRight,
  Blend,
  CaseSensitive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Expand,
  Gem,
  GripVertical,
  MessageCircleDashed,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Scale,
  Spline,
  Sparkles,
  Trash2,
  Type,
  Waves,
  WrapText,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { useKoharuStore } from '@/lib/store'
import {
  isTypeBarFactoryProfile,
  moveToolInList,
  newTypeBarCustomProfileId,
  removeTypeBarCustomProfile,
  renameTypeBarCustomProfile,
  resolveTypeBarProfile,
  sanitizeTypeBarGroups,
  setTypeBarCustomProfileTools,
  typeBarCatalog,
  typeBarFactory,
  typeBarToolsFor,
  type TypeBarProfile,
  type TypeBarTool,
} from '@/lib/typeBar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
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

/** One icon-only action beside the profile selector: its name lives in
 * its tooltip and its aria-label, never as text in the panel. */
function ProfileAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type='button'
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            className='grid size-6 shrink-0 place-items-center rounded-md border border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40'
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** Customizing one profile: the profile is picked inside the panel, from
 * the three factory ones or any the user created, and every profile keeps
 * its own tools in its own order. Its tools sit on the left (drag, or the
 * arrow buttons, to reorder; × takes one out, an empty group allowed),
 * the whole catalog on the right as icon-only buttons whose name is in
 * their tooltip: a tap adds a tool, another tap takes it back out. The
 * same panel under the bar and in Settings → Appearance → Floating bar;
 * every change saves at once. */
export function TypeBarCustomize({
  profile: initialProfile,
  onProfileChange,
  onDone,
}: {
  profile: string
  onProfileChange?: (profile: string) => void
  onDone?: () => void
}) {
  const { t } = useTranslation()
  const savedGroups = useKoharuStore((state) => state.typeBarGroups)
  const setGroups = useKoharuStore((state) => state.setTypeBarGroups)
  const customProfiles = useKoharuStore((state) => state.typeBarCustomProfiles)
  const setCustomProfiles = useKoharuStore((state) => state.setTypeBarCustomProfiles)
  const groups = sanitizeTypeBarGroups(savedGroups)
  const [selected, setSelected] = useState(initialProfile)
  const profile = resolveTypeBarProfile(
    selected,
    customProfiles,
    isTypeBarFactoryProfile(initialProfile) ? initialProfile : 'western',
  )
  const factory = isTypeBarFactoryProfile(profile)
  const customProfile = customProfiles.find((candidate) => candidate.id === profile)
  const tools = typeBarToolsFor(groups, customProfiles, profile)
  const profileName = factory
    ? t(`settings.appearance.typeBar.profiles.${profile}`)
    : (customProfile?.name ?? '')
  const [dragged, setDragged] = useState<number | null>(null)
  const [dropMark, setDropMark] = useState<{ index: number; after: boolean } | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const name = (tool: TypeBarTool) => t(typeBarToolNameKey[tool])
  const button =
    'grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40'

  const setTools = (next: TypeBarTool[]) => {
    if (factory) setGroups({ ...groups, [profile]: next })
    else setCustomProfiles(setTypeBarCustomProfileTools(customProfiles, profile, next))
  }
  const selectProfile = (next: string) => {
    setSelected(next)
    setEditing(null)
    setConfirmingDelete(false)
    onProfileChange?.(next)
  }
  /** Every profile name in use, factory ones by their shown name, so a
   * custom profile never takes a name another profile already shows. */
  const takenNames = (exceptId?: string) => {
    const names = new Set<string>()
    for (const candidate of ['western', 'oriental', 'specialized'] as const)
      names.add(t(`settings.appearance.typeBar.profiles.${candidate}`).trim().toLowerCase())
    for (const candidate of customProfiles)
      if (candidate.id !== exceptId) names.add(candidate.name.trim().toLowerCase())
    return names
  }
  const uniqueName = (base: string) => {
    const taken = takenNames()
    if (!taken.has(base.trim().toLowerCase())) return base
    let suffix = 2
    while (taken.has(`${base} ${suffix}`.trim().toLowerCase())) suffix++
    return `${base} ${suffix}`
  }
  const createProfile = (base: string, copied: TypeBarTool[], editName: boolean) => {
    const id = newTypeBarCustomProfileId()
    const profileLabel = uniqueName(base)
    setCustomProfiles([...customProfiles, { id, name: profileLabel, tools: [...copied] }])
    selectProfile(id)
    if (editName) setEditing(profileLabel)
  }
  const editingName = editing?.trim() ?? ''
  const editingInvalid =
    editing !== null && (editingName === '' || takenNames(profile).has(editingName.toLowerCase()))

  return (
    // Bounded on purpose: under the bar the panel sits in a `w-max` shell, so an
    // unbounded width stretches it to the catalog's unwrapped size, across the
    // canvas and the Script panel. Its columns scroll inside instead of
    // growing the panel's height.
    <div data-testid='type-bar-customize' className='w-full max-w-2xl min-w-72 text-[11px]'>
      <div className='mb-1.5 flex items-center justify-between gap-2'>
        <p className='font-semibold'>
          {t('settings.appearance.typeBar.customizeTitle', { profile: profileName })}
        </p>
        <div className='flex items-center gap-1'>
          {factory && (
            <button
              type='button'
              className='flex h-5 items-center gap-1 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground'
              onClick={() => setTools([...typeBarFactory[profile as TypeBarProfile]])}
            >
              <RotateCcw className='size-3' />
              {t('settings.appearance.typeBar.reset')}
            </button>
          )}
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
      <div className='mb-2 flex items-center gap-1'>
        <select
          aria-label={t('settings.appearance.typeBar.profile')}
          className='h-6 max-w-44 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[11px] text-foreground'
          value={profile}
          onChange={(event) => selectProfile(event.target.value)}
        >
          {(['western', 'oriental', 'specialized'] as const).map((candidate) => (
            <option key={candidate} value={candidate} className='bg-[Canvas] text-[CanvasText]'>
              {t(`settings.appearance.typeBar.profiles.${candidate}`)}
            </option>
          ))}
          {customProfiles.map((candidate) => (
            <option
              key={candidate.id}
              value={candidate.id}
              className='bg-[Canvas] text-[CanvasText]'
            >
              {candidate.name}
            </option>
          ))}
        </select>
        <ProfileAction
          label={t('settings.appearance.typeBar.newProfile')}
          onClick={() => createProfile(t('settings.appearance.typeBar.newProfile'), tools, true)}
        >
          <Plus className='size-3.5' />
        </ProfileAction>
        <ProfileAction
          label={t('settings.appearance.typeBar.duplicateProfile')}
          onClick={() => createProfile(profileName, tools, false)}
        >
          <Copy className='size-3.5' />
        </ProfileAction>
        {!factory && (
          <>
            <ProfileAction
              label={t('settings.appearance.typeBar.renameProfile')}
              onClick={() => {
                setConfirmingDelete(false)
                setEditing(profileName)
              }}
            >
              <Pencil className='size-3.5' />
            </ProfileAction>
            <ProfileAction
              label={t('settings.appearance.typeBar.deleteProfile')}
              onClick={() => {
                setEditing(null)
                setConfirmingDelete(true)
              }}
            >
              <Trash2 className='size-3.5' />
            </ProfileAction>
          </>
        )}
      </div>
      {editing !== null && !factory && (
        <div className='mb-2'>
          <div className='flex items-center gap-1'>
            <input
              aria-label={t('settings.appearance.typeBar.profileName')}
              className='h-6 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-[11px] text-foreground'
              value={editing}
              autoFocus
              onChange={(event) => setEditing(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !editingInvalid) {
                  setCustomProfiles(
                    renameTypeBarCustomProfile(customProfiles, profile, editingName),
                  )
                  setEditing(null)
                }
                if (event.key === 'Escape') setEditing(null)
              }}
            />
            <button
              type='button'
              aria-label={t('settings.appearance.typeBar.saveName')}
              disabled={editingInvalid}
              className={button}
              onClick={() => {
                setCustomProfiles(renameTypeBarCustomProfile(customProfiles, profile, editingName))
                setEditing(null)
              }}
            >
              <Check className='size-3.5' />
            </button>
            <button
              type='button'
              aria-label={t('common.cancel')}
              className={button}
              onClick={() => setEditing(null)}
            >
              <X className='size-3.5' />
            </button>
          </div>
          {editingInvalid && editingName !== '' && (
            <p className='mt-1 text-destructive'>
              {t('settings.appearance.typeBar.profileNameTaken')}
            </p>
          )}
        </div>
      )}
      {confirmingDelete && !factory && (
        <div className='mb-2 flex items-center gap-1'>
          <span className='min-w-0 flex-1 truncate'>
            {t('settings.appearance.typeBar.deleteProfileConfirm', { profile: profileName })}
          </span>
          <button
            type='button'
            className='text-destructive-foreground h-5 shrink-0 rounded bg-destructive px-1.5 hover:bg-destructive/90'
            onClick={() => {
              setCustomProfiles(removeTypeBarCustomProfile(customProfiles, profile))
              // Back to the first profile, as the approved mockup does.
              selectProfile('western')
            }}
          >
            {t('settings.appearance.typeBar.deleteProfile')}
          </button>
          <button
            type='button'
            className='h-5 shrink-0 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => setConfirmingDelete(false)}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}
      <div className='grid grid-cols-[minmax(0,1fr)_17rem] gap-3'>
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
                    onDragEnd={() => {
                      setDragged(null)
                      setDropMark(null)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      if (dragged === null || dragged === index) {
                        setDropMark(null)
                        return
                      }
                      const rect = event.currentTarget.getBoundingClientRect()
                      setDropMark({ index, after: event.clientY > rect.top + rect.height / 2 })
                    }}
                    onDrop={() => {
                      if (dragged !== null && dragged !== index) {
                        const after = dropMark?.index === index ? dropMark.after : false
                        const target = after
                          ? dragged < index
                            ? index
                            : index + 1
                          : dragged < index
                            ? index - 1
                            : index
                        setTools(moveToolInList(tools, dragged, target))
                      }
                      setDragged(null)
                      setDropMark(null)
                    }}
                    className={cn(
                      'flex items-center gap-1 rounded-md border border-input bg-background px-1 py-0.5',
                      dropMark?.index === index &&
                        (dropMark.after
                          ? 'border-b-2 border-b-primary'
                          : 'border-t-2 border-t-primary'),
                    )}
                  >
                    <GripVertical className='size-3 shrink-0 cursor-grab text-muted-foreground' />
                    <Icon className='size-3.5 shrink-0 text-muted-foreground' />
                    <span className='min-w-0 flex-1 truncate'>{name(tool)}</span>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.moveLeft', { name: name(tool) })}
                      disabled={index === 0}
                      className={button}
                      onClick={() => setTools(moveToolInList(tools, index, index - 1))}
                    >
                      <ArrowLeft className='size-3' />
                    </button>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.moveRight', { name: name(tool) })}
                      disabled={index === tools.length - 1}
                      className={button}
                      onClick={() => setTools(moveToolInList(tools, index, index + 1))}
                    >
                      <ArrowRight className='size-3' />
                    </button>
                    <button
                      type='button'
                      aria-label={t('settings.appearance.typeBar.remove', { name: name(tool) })}
                      className={button}
                      onClick={() => setTools(tools.filter((candidate) => candidate !== tool))}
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
          <p className='mb-1.5 text-[10px] text-muted-foreground'>
            {t('settings.appearance.typeBar.catalogHint')}
          </p>
          <div className='max-h-[50vh] overflow-y-auto pr-0.5'>
            {typeBarCatalog.map((group) => {
              const open = !collapsed.has(group.profile)
              const inBar = group.tools.filter((tool) => tools.includes(tool)).length
              return (
                <div key={group.profile} className='mb-1.5'>
                  <button
                    type='button'
                    aria-expanded={open}
                    className='mb-0.5 flex w-full items-center gap-1 text-left text-[10px] font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground'
                    onClick={() =>
                      setCollapsed((current) => {
                        const next = new Set(current)
                        if (open) next.add(group.profile)
                        else next.delete(group.profile)
                        return next
                      })
                    }
                  >
                    {open ? (
                      <ChevronDown className='size-3 shrink-0' />
                    ) : (
                      <ChevronRight className='size-3 shrink-0' />
                    )}
                    <span className='flex-1'>
                      {t(`settings.appearance.typeBar.profiles.${group.profile}`)}
                    </span>
                    <span className='font-normal normal-case'>
                      {t('settings.appearance.typeBar.catalogCount', {
                        inBar,
                        total: group.tools.length,
                      })}
                    </span>
                  </button>
                  {open && (
                    <div className='flex flex-wrap gap-1'>
                      {group.tools.map((tool) => {
                        const Icon = toolIcons[tool]
                        const present = tools.includes(tool)
                        return (
                          <Tooltip key={tool}>
                            <TooltipTrigger
                              render={
                                <button
                                  type='button'
                                  aria-label={name(tool)}
                                  aria-pressed={present}
                                  className={cn(
                                    'grid size-9 place-items-center rounded-md border border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                                    present &&
                                      'border-primary/60 bg-primary/10 text-primary hover:text-primary',
                                  )}
                                  onClick={() =>
                                    setTools(
                                      present
                                        ? tools.filter((candidate) => candidate !== tool)
                                        : [...tools, tool],
                                    )
                                  }
                                />
                              }
                            >
                              <Icon className='size-4' />
                            </TooltipTrigger>
                            <TooltipContent>{name(tool)}</TooltipContent>
                          </Tooltip>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
