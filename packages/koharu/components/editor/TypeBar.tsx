'use client'

import { useMutation } from '@tanstack/react-query'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ALargeSmall,
  Blend,
  Bold,
  ChevronDown,
  ChevronsLeftRight,
  Expand,
  Italic,
  Layers,
  MessageCircleDashed,
  MessageSquare,
  MoreHorizontal,
  Pilcrow,
  RefreshCw,
  RotateCw,
  RemoveFormatting,
  Scale,
  Spline,
  Type,
  TypeOutline,
  UnfoldHorizontal,
  UnfoldVertical,
  Waves,
} from 'lucide-react'
import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { menuGutter, menuItem, menuList } from '@/components/controls/barMenu'
import { Choice } from '@/components/controls/Choice'
import { ColorWell } from '@/components/controls/ColorWell'
import { FontPicker } from '@/components/controls/FontPicker'
import { PresetField } from '@/components/controls/PresetField'
import { RubyField } from '@/components/controls/RubyField'
import { SavedStyles } from '@/components/controls/SavedStyles'
import { ContextBar } from '@/components/editor/ContextBar'
import { TypeBarCustomize, typeBarToolNameKey } from '@/components/editor/TypeBarCustomize'
import { toHex, toRgba } from '@/lib/color'
import {
  expandLayerSelection,
  isBlockLayer,
  isLockedLayer,
  isTextLayer,
  letteringOf,
  plainText,
  walkLayers,
} from '@/lib/document'
import {
  FINE_ROTATION_MAX,
  FINE_ROTATION_MIN,
  FINE_ROTATION_STEP,
  fineRotationAngle,
  rotationAbout,
  textAngle,
  textCenter,
} from '@/lib/fineRotation'
import { preview } from '@/lib/preview'
import { readPage, send, useFonts, usePage, usePreferences, useProject } from '@/lib/queries'
import { savedPart } from '@/lib/savedStyles'
import {
  previewRotation,
  previewWarp,
  previewStyle,
  rotateLayers,
  setCase,
  setFit,
  setRole,
  setSourceText,
  setStyle,
  setText,
  setVisibility,
  setWarp,
  updateLettering,
  updateStyle,
} from '@/lib/scene'
import { useKeyboard, useShortcut } from '@/lib/shortcuts'
import { useKoharuStore, type CanvasTool } from '@/lib/store'
import {
  BOLD,
  KERNELS,
  SEMIBOLD,
  cellOf,
  faceIn,
  faceOf,
  heaviest,
  scriptOfText,
  usableFontWeights,
} from '@/lib/styles'
import {
  isTypeBarFactoryProfile,
  resolveTypeBarProfile,
  sanitizeTypeBarGroups,
  typeBarProfiles,
  typeBarToolsFor,
  TYPE_BAR_VISIBLE,
  type TypeBarProfile,
  type TypeBarTool,
} from '@/lib/typeBar'
import {
  WARP_BEND_MAX,
  WARP_BEND_MIN,
  WARP_BEND_STEP,
  sameWarp,
  warpBend,
  warpValue,
} from '@/lib/warp'
import {
  commands,
  type Align,
  type Bounds,
  type CharKey,
  type CharStyle,
  type Direction,
  type Emphasis,
  type FontFamily,
  type Kernel,
  type Layer,
  type LayerId,
  type Orientation,
  type PageId,
  type Role,
  type Text,
  type TextStyle,
  type Warp,
  type WarpStyle,
} from '@koharu/ipc/protocol'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { Toggle } from '@koharu/ui/components/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { clamp, cn } from '@koharu/ui/lib/utils'

/** The renderer's last font when no face names one. */
const FALLBACK_FONT = 'Arial'
const BLACK = '#000000'
const WHITE = '#FFFFFF'

/** The tools whose selection the bar follows; a brush's settings are on the tool rail. */
const TOOLS: CanvasTool[] = ['select', 'direct_select', 'balloon_vectors', 'text']

/** The selected texts' type settings in a bar beside them on the canvas, as Photoshop's Contextual
 * Task Bar shows a selection's type settings on the canvas: one row, centred below the texts, or
 * above when there's no room below, past the canvas's edge when the canvas is narrower.
 * Every setting a text's lettering has: the style it draws with, its direction, and its box's
 * fit. As Photoshop's Character panel, while the canvas types, a character setting styles the
 * selected characters, or the next ones typed at a caret; otherwise every character of every text
 * and block selected. A value the characters don't share shows empty. */
export function TypeBar() {
  const { t } = useTranslation()
  const tool = useKoharuStore((state) => state.tool)
  const page = usePage().data
  const selectedIds = useKoharuStore((state) => state.selectedLayers)
  const project = useProject().data
  const styles = project?.meta.styles
  const glossary = project?.meta.glossary
  // Ajustes → Etapas' reading order chooses the default profile: manga is
  // oriental, anything else western, as the setting defaults.
  const western = usePreferences().data?.pipeline?.detector?.reading_order !== 'manga'
  // The profile the reading order picks by default; a profile chosen by
  // hand on the bar (the specialized one above all) stands until the
  // default is chosen again. Each profile keeps its own tools and order.
  const defaultProfile: TypeBarProfile = western ? 'western' : 'oriental'
  const chosenProfile = useKoharuStore((state) => state.typeBarProfile)
  const setChosenProfile = useKoharuStore((state) => state.setTypeBarProfile)
  const customProfiles = useKoharuStore((state) => state.typeBarCustomProfiles)
  // A hand-picked profile may also be one the user created; one that no
  // longer exists hands back to the reading order's default.
  const profile = resolveTypeBarProfile(chosenProfile, customProfiles, defaultProfile)
  const profileName = isTypeBarFactoryProfile(profile)
    ? t(`settings.appearance.typeBar.profiles.${profile}`)
    : (customProfiles.find((candidate) => candidate.id === profile)?.name ?? '')
  const savedGroups = useKoharuStore((state) => state.typeBarGroups)
  const tools = typeBarToolsFor(sanitizeTypeBarGroups(savedGroups), customProfiles, profile)
  const [customizing, setCustomizing] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const availableFonts = useFonts().data
  const placed = useMemo(() => {
    if (!page) return []
    const leaves = expandLayerSelection(page.layers, selectedIds)
    return walkLayers(page.layers).filter(
      ({ layer }) => leaves.includes(layer.id) && (isTextLayer(layer) || isBlockLayer(layer)),
    )
  }, [page, selectedIds])
  const targets = useMemo(() => placed.map(({ layer }) => layer), [placed])
  // The scene refuses a whole edit that changes a locked layer, so a change goes only to the texts
  // not locked, themselves or by a layer above them.
  const editable = useMemo(
    () => placed.filter((place) => !isLockedLayer(place)).map(({ layer }) => layer),
    [placed],
  )
  const current = targets[0]
  const lettering: Text | null = current ? letteringOf(current) : null
  // What the first text's kernel gives it where its own style sets nothing; a new text being typed
  // has no language yet, which reads as Latin.
  const face = useMemo(
    () => (lettering ? faceOf(lettering, styles) : faceIn('Latn', null, styles)),
    [lettering, styles],
  )
  const defaultFont = face.family ?? FALLBACK_FONT
  const typing = useKoharuStore((state) => state.typing)
  // The newest style asked for shows on the first target until the page is read with it.
  const restyle = useMutation({
    mutationFn: (edit: { layer: LayerId; style: TextStyle; targets: Layer[]; patch: TextStyle }) =>
      setStyle(edit.targets, edit.patch),
    onSettled: readPage,
  })

  // While typing, what the canvas says its selected characters share; otherwise what every
  // character of the selected texts shares.
  const shared = useMemo(
    () => typing ?? sharedChars(targets.flatMap((layer) => letteringOf(layer) ?? [])),
    [typing, targets],
  )
  const drafted =
    current && restyle.isPending && restyle.variables.layer === current.id
      ? restyle.variables.style
      : null
  const style: TextStyle = {
    ...lettering?.style,
    ...drafted,
    chars: { ...shared.chars, ...drafted?.chars },
  }
  const chars = style.chars ?? {}
  const mixed = new Set(shared.mixed.filter((key) => drafted?.chars?.[key] === undefined))
  // A box and a path fit their text alike, a balloon's translation in a path; point text has no fit.
  const fits = targets.flatMap((layer) => {
    const frame = letteringOf(layer)?.frame
    return typeof frame === 'object' ? [(frame.box ?? frame.path)?.fit] : []
  })
  const fitted = fits.length > 0
  const autoFit = fitted && fits.every((fit) => fit === 'best')
  // Frames that don't share Auto share no size.
  const mixedFit = !autoFit && fits.includes('best')

  /** Merges `patch` into each target's style, shown at once on the first. */
  const apply = (patch: TextStyle) => {
    if (!current) return
    restyle.mutate({
      layer: current.id,
      style: { ...style, ...patch, chars: { ...chars, ...patch.chars } },
      targets: editable,
      patch,
    })
  }

  /** A character setting: while typing, the canvas styles the selected characters, or holds it
   * for the next ones typed at a caret; otherwise every character of each target takes it. */
  const applyChars = (patch: CharStyle) => {
    if (!typing) return apply({ chars: patch })
    // A mark can't unset a value, so no border on some characters is a border no wide.
    const marked = patch.stroke === null ? { ...patch, stroke: undefined, stroke_width: 0 } : patch
    send(commands.styleTyping, marked)
    // The characters take a size when the text is committed, and their frame stops fitting it now.
    if (patch.size != null && fitted) send(setFit, editable, 'none')
  }
  const change = (patch: TextStyle) => (patch.chars ? applyChars(patch.chars) : apply(patch))

  // Where the bar stands while the page shows a number being chosen, since the texts may grow under
  // it and take it from the pointer: until the pointer leaves it, or others are selected.
  const [held, setHeld] = useState<Bounds | null>(null)
  const [rotationOpen, setRotationOpen] = useState(false)
  const [rotationDraft, setRotationDraft] = useState<number | null>(null)
  const [warpOpen, setWarpOpen] = useState(false)
  const [warpDraft, setWarpDraft] = useState<{ style: WarpStyle; bend: number } | null>(null)
  useEffect(() => {
    setHeld(null)
    setRotationOpen(false)
    setRotationDraft(null)
    setWarpOpen(false)
    setWarpDraft(null)
  }, [selectedIds])
  /** Shows what `change` would make of `patch`. */
  const show = (patch: TextStyle) => {
    setHeld((held) => held ?? selectionBounds)
    if (typing && patch.chars) send(commands.previewTyping, patch.chars)
    else send(previewStyle, editable, patch)
  }
  /** Shows the page as it is again. */
  const restore = () => {
    if (typing) send(commands.previewTyping, null)
    send(preview, null)
  }
  /** A number field's handlers, `styleOf` giving the style of its number. */
  const choosing = (styleOf: (value: number) => TextStyle) => ({
    onPreview: (value: number) => show(styleOf(value)),
    onCancel: restore,
    onChange: (value: number) => change(styleOf(value)),
  })

  const families = useMemo(() => {
    const available = availableFonts ?? []
    return available.some((family) => sameFont(family.name, defaultFont))
      ? available
      : [...available, placeholderFamily(defaultFont)]
  }, [availableFonts, defaultFont])
  const family = mixed.has('family') ? '' : (chars.family ?? defaultFont)
  const selectedFamily = families.find((candidate) => sameFont(candidate.name, family))
  const italic = Boolean(chars.italic ?? face.italic)
  const weight = chars.weight ?? face.weight ?? 400
  const bold = !mixed.has('weight') && weight >= SEMIBOLD
  const weights = usableFontWeights(selectedFamily)
  // What the selected family has no face for, the renderer fakes.
  const faux = fauxStyles(selectedFamily, italic)
  const size = mixed.has('size') || mixedFit ? null : Math.round((chars.size ?? 24) * 100) / 100
  const strokeWidth = chars.stroke_width ?? 0
  const stroke = chars.stroke ?? null
  const strokeEnabled = stroke !== null && stroke[3] > 0 && strokeWidth > 0
  const direction: Direction = lettering?.direction ?? 'horizontal'
  // A text that sets none draws at the start, the scene's default, whichever way it runs.
  const align: Align = style.align ?? 'start'
  const hyphenations = targets.map((layer) => letteringOf(layer)?.style?.hyphenation !== false)
  const hyphenation = hyphenations.length > 0 && hyphenations.every(Boolean)
  const mixedHyphenation = hyphenations.includes(true) && hyphenations.includes(false)
  const blocks = editable.filter(isBlockLayer)
  const roles = new Set(blocks.map((layer) => layer.role ?? 'text'))
  const role: Role | null = roles.size === 1 ? [...roles][0] : null
  const opacities = new Set(targets.map((layer) => Math.round(layer.opacity * 100)))
  const opacity = opacities.size === 1 ? [...opacities][0] : null
  // Contrastar from the bar acts on the one selected block: its translation
  // when it has one, its source otherwise. The answer waits under the bar
  // until it is used or left; nothing is written before then, as in the
  // Script panel.
  const contrastBlock = blocks.length === 1 ? blocks[0] : null
  const contrastField =
    contrastBlock && plainText(contrastBlock.translation).trim() ? 'translation' : 'source'
  const [contrast, setContrast] = useState<{ current: string; other: string } | null>(null)
  // The vector tools edit the one selected text: its frame's nodes, or the
  // outline of the balloon holding it. A text outside a balloon has no
  // outline to edit, and a locked text or balloon takes no edit.
  const setTool = useKoharuStore((state) => state.setTool)
  const vectorLink = useKoharuStore((state) => state.vectorLink)
  const setVectorLink = useKoharuStore((state) => state.setVectorLink)
  const single = targets.length === 1 && !typing ? placed[0] : null
  const balloonAncestor = single?.ancestors.find((ancestor) => ancestor.kind === 'balloon')
  const vectorLocked = !single || isLockedLayer(single) || Boolean(balloonAncestor?.locked)
  const vectorTool = tool === 'direct_select' || tool === 'balloon_vectors'
  // Point text and a growing box have no path frame for the nodes tool.
  const singleFrame = single ? letteringOf(single.layer)?.frame : null
  const frameEditable =
    singleFrame != null &&
    typeof singleFrame === 'object' &&
    (singleFrame.path !== undefined || singleFrame.box?.fit !== 'grow')
  // Fine rotation turns the one selected text about its frame's centre;
  // linked to its balloon, the outline turns with it in the same step.
  const currentAngle = single ? textAngle(letteringOf(single.layer)) : null
  const rotationDisabled = vectorLocked || currentAngle === null
  const rotationIds: LayerId[] = single
    ? [
        single.layer.id,
        ...(vectorLink && balloonAncestor && !balloonAncestor.locked ? [balloonAncestor.id] : []),
      ]
    : []
  const shownAngle = rotationDraft ?? (currentAngle === null ? 0 : fineRotationAngle(currentAngle))
  const rotationBy = (target: number) =>
    rotationAbout(
      target - (currentAngle ?? 0),
      textCenter(single ? letteringOf(single.layer) : null),
    )
  const previewAngle = (target: number) => {
    const angle = fineRotationAngle(target)
    setRotationDraft(angle)
    if (!rotationDisabled) void previewRotation(rotationIds, rotationBy(angle))
  }
  const commitAngle = (target: number) => {
    if (rotationDisabled || currentAngle === null) return
    const angle = fineRotationAngle(target)
    setRotationDraft(null)
    if (Math.abs(angle - currentAngle) > 1e-9) send(rotateLayers, rotationIds, rotationBy(angle))
    else void preview(null)
  }
  const cancelAngle = () => {
    setRotationDraft(null)
    void preview(null)
  }
  // Curved text bends the one selected text's envelope, as Photoshop's
  // Warp Text does; a locked text takes no bend, and typing has no layer
  // to bend yet.
  const currentWarp: Warp | null = single ? (letteringOf(single.layer)?.warp ?? null) : null
  const warpDisabled = !single || isLockedLayer(single) || Boolean(typing)
  const shownWarp = warpDraft ?? {
    style: currentWarp?.style ?? ('arc' as WarpStyle),
    bend: currentWarp?.bend ?? 0,
  }
  const previewBend = (style: WarpStyle, bend: number) => {
    const next = { style, bend: warpBend(bend) }
    setWarpDraft(next)
    if (!warpDisabled && single) void previewWarp([single.layer], warpValue(next.style, next.bend))
  }
  const commitWarp = (style: WarpStyle, bend: number) => {
    if (warpDisabled || !single) return
    const next = warpValue(style, bend)
    setWarpDraft(null)
    if (!sameWarp(next, currentWarp)) send(setWarp, [single.layer], next)
    else void preview(null)
  }
  const cancelWarp = () => {
    setWarpDraft(null)
    void preview(null)
  }
  const contrastRun = useMutation({
    mutationFn: (input: { page: PageId; layer: LayerId; field: 'source' | 'translation' }) =>
      commands.contrastBlock(input.page, input.layer, input.field),
    onMutate: () => setContrast(null),
    onSuccess: (other, input) =>
      setContrast({
        current:
          input.field === 'source'
            ? plainText(contrastBlock?.source)
            : plainText(contrastBlock?.translation),
        other,
      }),
  })

  // The bar sits by the selection as the canvas lays it out, a point text's lines and the text
  // being typed included.
  const selectionBounds = useKoharuStore((state) => state.selectionBounds)
  const fitScale = useKoharuStore((state) => state.fitScale)
  // A new text being typed has no layer yet for its paragraph to go to.
  const paragraph = targets.length > 0
  const shown =
    selectionBounds && (targets.length > 0 || typing) && TOOLS.includes(tool)
      ? selectionBounds
      : null
  // A text's kernel shows `+` while its own values or marks set what its kernel's face does, as
  // Photoshop marks a character style with overrides. A text with no kernel is antique's.
  const kernels = new Set(
    targets.map((layer): Kernel => letteringOf(layer)?.style?.kernel ?? 'antique'),
  )
  const kernel = kernels.size === 1 ? [...kernels][0] : undefined
  const own = (style: CharStyle | null | undefined) =>
    style?.family != null || style?.weight != null || style?.italic != null
  const overridden = targets.some((layer) => {
    const text = letteringOf(layer)
    return own(text?.style?.chars) || (text?.content ?? []).some((span) => own(span.attributes))
  })
  /** Redefines the first text's style from its own values, as Google Docs' Update 'Heading 1' to
   * match does, which every text of that style then takes. */
  const updateToMatch = () => {
    if (!lettering || !kernel) return
    const script = scriptOfText(lettering)
    const style = cellOf(kernel, script, styles)
    const chars = lettering.style?.chars
    send(updateStyle, editable, kernel, script, {
      family: chars?.family ?? style?.family ?? null,
      weight: chars?.weight ?? style?.weight ?? null,
      italic: chars?.italic ?? style?.italic ?? null,
    })
  }
  const toggleBold = () => applyChars({ weight: bold ? 400 : BOLD })
  const toggleItalic = () => applyChars({ italic: !italic })
  // Leading is the paragraph's, a multiple of the size; tracking the characters' own, a mark where
  // they differ.
  const leading = style.line_height ?? AUTO_LEADING
  const tracking = mixed.has('tracking') ? null : (chars.tracking ?? 0)
  const border = (width: number) => ({
    chars: { stroke_width: width, stroke: stroke ?? toRgba(WHITE) },
  })
  // What a saved style leaves out: what the texts don't share, a border's colour and width being
  // one value, and a size that Auto chose.
  const unsaved = new Set<string>(mixed)
  if (mixed.has('stroke') || mixed.has('stroke_width')) unsaved.add('stroke').add('stroke_width')
  if (autoFit || mixedFit) unsaved.add('size')
  for (const key of ['align', 'line_height'] as const) {
    const values = targets.map((layer) => letteringOf(layer)?.style?.[key])
    if (new Set(values).size > 1) unsaved.add(key)
  }
  // How the text looks, with the font's own values where it sets none.
  const look: TextStyle = {
    chars: {
      family,
      weight,
      italic,
      size,
      fill: chars.fill ?? toRgba(BLACK),
      tracking,
      ...(strokeEnabled ? { stroke, stroke_width: strokeWidth } : { stroke: null }),
    },
    align,
    line_height: style.line_height ?? null,
  }
  /** Copies a saved style onto the selected texts, or while typing its character values onto the
   * selected characters. */
  const applyLook = (look: TextStyle) => (typing ? applyChars(look.chars ?? {}) : apply(look))
  // With every selected text locked, themselves or by a layer above them, nothing can change: the
  // bar shows their values dimmed and takes no input, as a disabled control does.
  const locked = !typing && targets.length > 0 && editable.length === 0
  const styling = { enabled: shown !== null && !locked, preventDefault: true }
  useShortcut('bold', toggleBold, styling)
  useShortcut('italic', toggleItalic, styling)
  useShortcut(
    ['biggerType', 'smallerType'],
    (key) => size !== null && change(sizeStyle(size + steps[key])),
    styling,
  )
  useShortcut(
    ['tighterLeading', 'looserLeading'],
    (key) => change(leadingStyle(leading + steps[key] / (chars.size ?? 24))),
    styling,
  )
  useShortcut(
    ['tighterTracking', 'looserTracking'],
    (key) => tracking !== null && change(trackingStyle(tracking + steps[key])),
    styling,
  )
  useShortcut(
    ['alignStart', 'alignCenter', 'alignEnd'],
    (key) => paragraph && apply({ align: aligns[key] }),
    styling,
  )
  const keyboard = useKeyboard()
  if (!shown) return null

  // Two rows, in the order of Photoshop's type options bar: the style, the font, its weight, its
  // size, and its leading above, the numbers as narrow as they are so the style's and the font's
  // names have room; below, bold, italic, and the text's colour, a letter over it as Word's font
  // colour button draws, then the edge, as Clip Studio Paint's Edge is a setting of its own with its
  // colour and width, the letter outlined over its colour, then the direction, how characters stand
  // in a column, ruby, and emphasis marks, the alignment, and the tracking, so the rows are about as
  // wide as each other. The saved styles come first below, under the style.
  // Each button group is one cell, its buttons sharing its width, as Pages sets B, I, and U; the rows
  // are as wide as each other: the font menu takes what the upper one leaves, and the lower one
  // stretches its groups to fill it.
  const cell =
    'flex h-6 gap-px rounded-md border border-input bg-background p-px *:h-full *:min-w-0 *:flex-1 *:rounded-[calc(var(--radius-md)-2px)] *:border-0'
  const toggle =
    'h-full min-w-0 px-0 text-muted-foreground data-[pressed]:bg-primary data-[pressed]:text-primary-foreground data-[pressed]:hover:bg-primary/90'
  // Each catalog tool as the bar draws it; the profile's group picks and
  // orders them, mixing profiles freely.
  const toolNodes: Record<TypeBarTool, ReactNode> = {
    case: (
      <>
        {/* Western lettering is shouted or sentenced whole; the glossary's
          own writing survives either. */}
        <SampleMenu
          label={t('inspector.case')}
          values={CASES}
          value={null}
          unset='sentence'
          disabled={Boolean(typing) || targets.length === 0}
          name={(value) => t(`inspector.${value === 'uppercase' ? 'uppercase' : 'sentenceCase'}`)}
          sample={(value) => (
            <span className='text-[9px] font-bold'>{value === 'uppercase' ? 'AA' : 'Aa'}</span>
          )}
          onPick={(mode) => send(setCase, editable, mode, glossary)}
        />
      </>
    ),
    fit: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.fitBalloon')}
                className={toggle}
                disabled={!fitted}
                pressed={autoFit}
                onPressedChange={(fit) => send(setFit, editable, fit ? 'best' : 'none')}
              />
            }
          >
            <Expand className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>{t('inspector.fitBalloon')}</TooltipContent>
        </Tooltip>
      </>
    ),
    hyphenation: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.hyphenation')}
                className={toggle}
                disabled={!paragraph}
                pressed={hyphenation && !mixedHyphenation}
                onPressedChange={(allowed) => apply({ hyphenation: allowed })}
              />
            }
          >
            <span className='text-[9px] leading-none font-bold'>
              ab-
              <br />
              cd
            </span>
          </TooltipTrigger>
          <TooltipContent>{t('inspector.hyphenation')}</TooltipContent>
        </Tooltip>
      </>
    ),
    blockType: (
      <>
        <SampleMenu
          label={t('inspector.blockType')}
          values={ROLES}
          value={role}
          unset='text'
          disabled={blocks.length === 0}
          name={(value) => t(`layers.roles.${value}`)}
          sample={() => <MessageSquare className='size-3.5' />}
          onPick={(next) =>
            send(
              setRole,
              blocks.map((layer) => layer.id),
              next,
            )
          }
        />
      </>
    ),
    direction: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.vertical')}
                className={toggle}
                disabled={!paragraph}
                pressed={direction === 'vertical'}
                onPressedChange={(vertical) =>
                  send(updateLettering, editable, {
                    direction: vertical ? 'vertical' : 'horizontal',
                  })
                }
              />
            }
          >
            {/* Columns of text read from the right, as vertical text sets. */}
            <svg
              aria-hidden='true'
              viewBox='0 0 24 24'
              fill='none'
              stroke='currentColor'
              strokeWidth={2}
              strokeLinecap='round'
              className='size-3.5'
            >
              <path d='M18 4v16M12 4v11M6 4v7' />
            </svg>
          </TooltipTrigger>
          <TooltipContent>
            {t('inspector.textDirection')}
            <span className='ml-2 opacity-60'>{t(`inspector.${direction}`)}</span>
          </TooltipContent>
        </Tooltip>
      </>
    ),
    orientation: (
      <>
        {/* How the selected characters stand in a column, as Clip Studio Paint's TateChuYoko
      and CSS's text-orientation set them; horizontal text has no use for it. */}
        <SampleMenu
          label={t('inspector.orientation')}
          values={ORIENTATIONS}
          value={mixed.has('orientation') ? null : (chars.orientation ?? 'mixed')}
          unset='mixed'
          disabled={direction !== 'vertical'}
          name={(value) =>
            value === 'mixed' ? t('inspector.auto') : t(`inspector.orientations.${value}`)
          }
          sample={(value, compact) => <OrientationSample value={value} compact={compact} />}
          onPick={(orientation) => applyChars({ orientation })}
        />
      </>
    ),
    ruby: (
      <>
        <RubyField typing={typing} />
      </>
    ),
    emphasis: (
      <>
        {/* The mark beside each selected character, as InDesign's Kenten lists them. */}
        <SampleMenu
          label={t('inspector.emphasis')}
          values={EMPHASES}
          value={mixed.has('emphasis') ? null : (chars.emphasis ?? 'none')}
          unset='none'
          name={(value) => t(`inspector.emphasisMarks.${value}`)}
          sample={(value, compact) => <EmphasisSample value={value} compact={compact} />}
          onPick={(emphasis) => applyChars({ emphasis })}
        />
      </>
    ),
    balloonVectors: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.vectors.balloon')}
                className={toggle}
                disabled={vectorLocked || !balloonAncestor}
                pressed={tool === 'balloon_vectors'}
                onPressedChange={(pressed) => setTool(pressed ? 'balloon_vectors' : 'select')}
              />
            }
          >
            <MessageCircleDashed className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>
            {balloonAncestor ? t('inspector.vectors.balloon') : t('inspector.vectors.noBalloon')}
          </TooltipContent>
        </Tooltip>
      </>
    ),
    nodes: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.vectors.nodes')}
                className={toggle}
                disabled={vectorLocked || !frameEditable}
                pressed={tool === 'direct_select'}
                onPressedChange={(pressed) => setTool(pressed ? 'direct_select' : 'select')}
              />
            }
          >
            <Spline className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>{t('inspector.vectors.nodes')}</TooltipContent>
        </Tooltip>
      </>
    ),
    fineRotation: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.rotation.fine')}
                className={toggle}
                disabled={rotationDisabled}
                pressed={rotationOpen}
                onPressedChange={(pressed) => {
                  setRotationOpen(pressed)
                  if (!pressed) cancelAngle()
                }}
              />
            }
          >
            <RotateCw className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>{t('inspector.rotation.fine')}</TooltipContent>
        </Tooltip>
      </>
    ),
    curvedText: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('inspector.curve.title')}
                className={toggle}
                disabled={warpDisabled}
                pressed={warpOpen}
                onPressedChange={(pressed) => {
                  setWarpOpen(pressed)
                  if (!pressed) cancelWarp()
                }}
              />
            }
          >
            <Waves className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>{t('inspector.curve.title')}</TooltipContent>
        </Tooltip>
      </>
    ),
    opacity: (
      <>
        <SampleMenu
          label={t('inspector.opacity')}
          values={OPACITIES}
          value={opacity === null ? null : String(opacity)}
          unset='100'
          disabled={editable.length === 0}
          name={(value) => `${value}%`}
          sample={() => <Blend className='size-3.5' />}
          onPick={(value) =>
            send(
              setVisibility,
              editable.map((layer) => layer.id),
              null,
              Number(value) / 100,
            )
          }
        />
      </>
    ),
    contrast: (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size='sm'
                aria-label={t('story.contrast.button')}
                className={toggle}
                disabled={!contrastBlock || Boolean(typing) || contrastRun.isPending}
                pressed={contrast !== null}
                onPressedChange={() => {
                  if (!page || !contrastBlock) return
                  contrastRun.mutate({
                    page: page.id,
                    layer: contrastBlock.id,
                    field: contrastField,
                  })
                }}
              />
            }
          >
            <Scale className='size-3.5' />
          </TooltipTrigger>
          <TooltipContent>{t('story.contrast.button')}</TooltipContent>
        </Tooltip>
      </>
    ),
  }
  return (
    // Every menu's arrow a size down from a field's, over the controls' own, as the bar is compact.
    <ContextBar
      bounds={held ?? shown}
      onPointerLeave={({ buttons }) => buttons === 0 && setHeld(null)}
      aria-label={t('inspector.type')}
      data-testid='type-bar'
      aria-disabled={locked}
      inert={locked}
      className={cn(
        'flex-col items-stretch gap-1.5 [&_.lucide-chevron-down]:size-2.5!',
        locked && '*:opacity-50',
      )}
    >
      <div className='flex gap-1.5'>
        {/* The style, as Google Docs' style menu: pick one, or redefine it from this text, or clear
        what this text sets apart from it. */}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  aria-label={t('styles.kernel')}
                  className='flex h-6 w-26 shrink-0 items-center justify-between gap-1 rounded-md border border-input bg-background pr-1.5 pl-1 text-[11px] outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'
                />
              }
            >
              {/* A pilcrow on a tile, as the script menu in Settings shows a script's letters, so
                the style reads apart from the face's menus beside it. */}
              <span className='flex min-w-0 items-center gap-1'>
                <span className='grid size-4 shrink-0 place-items-center rounded-xs bg-primary/10 text-primary'>
                  <Pilcrow className='size-2.5' />
                </span>
                <span className='truncate'>
                  {kernel ? `${t(`styles.kernels.${kernel}`)}${overridden ? '+' : ''}` : ''}
                </span>
              </span>
              <ChevronDown className='size-3 shrink-0 text-muted-foreground' />
            </TooltipTrigger>
            <TooltipContent>{t('styles.kernel')}</TooltipContent>
          </Tooltip>
          {/* As wide as its trigger, wider only for a label that needs it, as the weight's list. */}
          <DropdownMenuContent align='start' className={`min-w-fit ${menuGutter}`}>
            {/* Above the styles, which scroll in a list of their own below, so its scrollbar runs
              beside them alone; always there, dimmed while the text sets nothing of its own, as a
              menu shows a command it can't run, so they're found before they're needed. */}
            {kernel && (
              <>
                <DropdownMenuItem
                  className='text-[11px]'
                  disabled={!own(lettering?.style?.chars)}
                  onClick={updateToMatch}
                >
                  <RefreshCw className='size-3 text-muted-foreground' />
                  {t('styles.updateToMatch', { name: t(`styles.kernels.${kernel}`) })}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className='text-[11px]'
                  disabled={!overridden}
                  onClick={() => apply({ chars: { family: null, weight: null, italic: null } })}
                >
                  {/* Clear formatting's Tx, as Word and Google Docs draw it. */}
                  <RemoveFormatting className='size-3 text-muted-foreground' />
                  {t('styles.clearOverrides')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <ScrollArea viewportClassName='max-h-60'>
              <DropdownMenuRadioGroup
                value={kernel ?? ''}
                // Picking a style clears the values it sets, as InDesign applies a character style
                // with Clear Overrides; while typing it still goes to the whole text.
                onValueChange={(next) =>
                  apply({
                    kernel: next as Kernel,
                    chars: { family: null, weight: null, italic: null },
                  })
                }
              >
                {KERNELS.map((value) => (
                  <DropdownMenuRadioItem key={value} value={value} className={menuItem}>
                    {t(`styles.kernels.${value}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* A flex box, so the inline trigger sets no line box taller than the row's other fields. */}
        <div className='flex w-33 min-w-0 grow'>
          <FontPicker
            value={family}
            families={families}
            size='sm'
            onChange={(next) => applyChars({ family: next })}
          />
        </div>
        <Choice
          size='sm'
          value={mixed.has('weight') ? '' : String(nearestFontWeight(weights, weight))}
          choices={Object.fromEntries(weights.map((value) => [value, String(value)]))}
          label={t('inspector.fontWeight')}
          className='w-12 shrink-0'
          onChange={(next) => applyChars({ weight: Number(next) })}
        />
        {/* The size, leading, and tracking fields are as wide as the longest value they show:
        size's 1295.5. */}
        <div className='w-19.5 shrink-0'>
          <PresetField
            name='font-size'
            testId='type-size'
            icon={<ALargeSmall />}
            value={size}
            min={MIN_SIZE}
            max={MAX_SIZE}
            step={1}
            presets={fontSizes}
            label={t('inspector.fontSize')}
            menuLabel={t('inspector.chooseFontSize')}
            auto={{
              label: t('inspector.auto'),
              // The size the canvas fits it at.
              value:
                size !== null && fitScale !== null ? Math.round(size * fitScale * 10) / 10 : null,
              active: autoFit,
              available: fitted,
              onPick: () => send(setFit, editable, 'best'),
            }}
            {...choosing(sizeStyle)}
          />
        </div>
        {/* Beside the size, as Photoshop's Character panel sets leading. */}
        <div className='w-19.5 shrink-0'>
          <PresetField
            name='leading'
            icon={<UnfoldVertical />}
            step={1}
            value={Math.round(leading * 100)}
            min={MIN_LEADING * 100}
            max={MAX_LEADING * 100}
            presets={leadings}
            label={t('inspector.leading')}
            menuLabel={t('inspector.chooseLeading')}
            auto={{
              label: t('inspector.auto'),
              value: Math.round(AUTO_LEADING * 100),
              active: style.line_height == null,
              available: paragraph,
              onPick: () => paragraph && apply({ line_height: null }),
            }}
            {...choosing((percent) => leadingStyle(percent / 100))}
          />
        </div>
        {/* Profiles and Customize hide behind one icon-only button, so the
            bar keeps just its two tool rows; the active profile is named
            in the tooltip and aria-label, never as text on the bar. */}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  aria-label={t('settings.appearance.typeBar.profileMenu', {
                    profile: profileName,
                  })}
                  className='relative grid size-6 shrink-0 place-items-center rounded-full border border-input bg-background text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'
                />
              }
            >
              <Layers aria-hidden className='size-3.5' />
              <span
                aria-hidden
                className='absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary'
              />
            </TooltipTrigger>
            <TooltipContent>
              {t('settings.appearance.typeBar.profileMenu', {
                profile: profileName,
              })}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align='end' className={`min-w-fit ${menuGutter}`}>
            <DropdownMenuRadioGroup
              value={profile}
              onValueChange={(next) => setChosenProfile(next === defaultProfile ? null : next)}
            >
              {typeBarProfiles.map((candidate) => (
                <DropdownMenuRadioItem key={candidate} value={candidate} className={menuItem}>
                  {t(`settings.appearance.typeBar.profiles.${candidate}`)}
                </DropdownMenuRadioItem>
              ))}
              {customProfiles.map((candidate) => (
                <DropdownMenuRadioItem key={candidate.id} value={candidate.id} className={menuItem}>
                  {candidate.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={menuItem}
              aria-pressed={customizing}
              onClick={() => setCustomizing((open) => !open)}
            >
              {t('settings.appearance.typeBar.customize')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className='flex gap-1.5'>
        <SavedStyles style={savedPart(look, unsaved)} onApply={applyLook} />
        <div className={cn(cell, 'w-18 grow')}>
          {(
            [
              [
                'bold',
                Bold,
                faux.bold ? t('inspector.fontStyles.fauxBold') : t('inspector.fontStyles.bold'),
                bold,
                toggleBold,
              ],
              [
                'italic',
                Italic,
                faux.italic
                  ? t('inspector.fontStyles.fauxItalic')
                  : t('inspector.fontStyles.italic'),
                italic,
                toggleItalic,
              ],
            ] as const
          ).map(([shortcut, Icon, label, pressed, onToggle]) => (
            <Tooltip key={shortcut}>
              <TooltipTrigger
                render={
                  <Toggle
                    size='sm'
                    aria-label={label}
                    className={toggle}
                    pressed={pressed}
                    onPressedChange={onToggle}
                  />
                }
              >
                <Icon className='size-3.5' />
              </TooltipTrigger>
              <TooltipContent>
                {label}
                <span className='ml-2 opacity-60'>{keyboard.label(shortcut)}</span>
              </TooltipContent>
            </Tooltip>
          ))}
          <ColorWell
            label={t('inspector.textColor')}
            size='sm'
            glyph={<Type className='size-3.5 text-foreground' />}
            value={mixed.has('fill') ? '' : chars.fill ? toHex(chars.fill) : BLACK}
            onChange={(color) => color && applyChars({ fill: toRgba(color) })}
          />
        </div>
        {/* The edge's colour a button wide, and its width the rest. */}
        <div
          role='group'
          aria-label={t('inspector.border')}
          className={cn(cell, 'grid w-23 grow grid-cols-[1.75rem_1fr] *:w-auto')}
        >
          <ColorWell
            label={t('inspector.borderColor')}
            size='sm'
            allowTransparent
            glyph={<TypeOutline strokeWidth={1.5} className='size-3.5 text-foreground' />}
            value={strokeEnabled && stroke ? toHex(stroke) : null}
            onChange={(color) =>
              applyChars(
                color === null
                  ? { stroke: null }
                  : { stroke: toRgba(color), stroke_width: strokeWidth > 0 ? strokeWidth : 1.5 },
              )
            }
          />
          <PresetField
            name='border-width'
            icon={<ChevronsLeftRight />}
            step={0.5}
            value={strokeWidth > 0 ? strokeWidth : 1.5}
            min={0.5}
            max={32}
            presets={borderWidths}
            label={t('inspector.borderWidth')}
            menuLabel={t('inspector.chooseBorderWidth')}
            className='h-5 rounded-[4px] border-0 bg-transparent dark:bg-transparent'
            {...choosing(border)}
          />
        </div>
        {tools.length > 0 && (
          <div className={cn(cell, 'w-26 grow')}>
            {tools.slice(0, TYPE_BAR_VISIBLE).map((tool) => (
              <Fragment key={tool}>{toolNodes[tool]}</Fragment>
            ))}
            {tools.length > TYPE_BAR_VISIBLE && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size='sm'
                      aria-label={t('settings.appearance.typeBar.moreTools')}
                      className={toggle}
                      pressed={overflowOpen}
                      onPressedChange={setOverflowOpen}
                    />
                  }
                >
                  <MoreHorizontal className='size-3.5' />
                </TooltipTrigger>
                <TooltipContent>{t('settings.appearance.typeBar.moreTools')}</TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
        <div role='group' aria-label={t('inspector.alignment')} className={cn(cell, 'w-16.5 grow')}>
          {(
            [
              [
                'start',
                AlignLeft,
                direction === 'vertical' ? t('inspector.alignTop') : t('inspector.alignLeft'),
              ],
              [
                'center',
                AlignCenter,
                direction === 'vertical' ? t('inspector.alignMiddle') : t('inspector.alignCenter'),
              ],
              [
                'end',
                AlignRight,
                direction === 'vertical' ? t('inspector.alignBottom') : t('inspector.alignRight'),
              ],
            ] as const
          ).map(([value, Icon, label]) => (
            <Tooltip key={value}>
              <TooltipTrigger
                render={
                  <button
                    type='button'
                    aria-label={label}
                    aria-pressed={align === value}
                    data-active={align === value}
                    disabled={!paragraph}
                    className='grid place-items-center rounded-[4px] text-muted-foreground hover:text-foreground data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary/90'
                    onClick={() => apply({ align: value })}
                  />
                }
              >
                <Icon className='size-3' />
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        {/* Under the leading, as Photoshop's Character panel sets tracking. */}
        <div className='w-19.5 shrink-0'>
          <PresetField
            name='tracking'
            icon={<UnfoldHorizontal />}
            step={1}
            value={tracking}
            min={MIN_TRACKING}
            max={MAX_TRACKING}
            presets={trackings}
            label={t('inspector.tracking')}
            menuLabel={t('inspector.chooseTracking')}
            {...choosing(trackingStyle)}
          />
        </div>
      </div>
      {overflowOpen && tools.length > TYPE_BAR_VISIBLE && (
        <div className='flex flex-col gap-1 border-t border-border/60 pt-1.5'>
          {tools.slice(TYPE_BAR_VISIBLE).map((tool) => (
            <div key={tool} className='flex items-center justify-between gap-2'>
              <span className='text-[11px] text-muted-foreground'>
                {t(typeBarToolNameKey[tool])}
              </span>
              <div className={cn(cell, 'w-14')}>{toolNodes[tool]}</div>
            </div>
          ))}
        </div>
      )}
      {rotationOpen && !rotationDisabled && (
        <div className='flex items-center gap-1 border-t border-border/60 pt-1.5 text-[11px]'>
          <span className='shrink-0 text-muted-foreground'>{t('inspector.rotation.fine')}</span>
          <button
            type='button'
            aria-label='-0.1°'
            className='h-5 shrink-0 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => commitAngle(shownAngle - FINE_ROTATION_STEP)}
          >
            −0.1°
          </button>
          <input
            type='range'
            aria-label={t('inspector.rotation.angle')}
            min={FINE_ROTATION_MIN}
            max={FINE_ROTATION_MAX}
            step={FINE_ROTATION_STEP}
            value={shownAngle}
            className='min-w-0 grow'
            onChange={(event) => previewAngle(Number(event.target.value))}
            onPointerUp={() => commitAngle(shownAngle)}
            onKeyUp={(event) => {
              if (event.key === 'Escape') cancelAngle()
              else commitAngle(shownAngle)
            }}
          />
          <input
            type='number'
            aria-label={t('inspector.rotation.angle')}
            min={FINE_ROTATION_MIN}
            max={FINE_ROTATION_MAX}
            step={FINE_ROTATION_STEP}
            value={shownAngle.toFixed(1)}
            className='h-5 w-14 shrink-0 rounded border border-input bg-background px-1 text-right'
            onChange={(event) => previewAngle(Number(event.target.value))}
            onBlur={() => commitAngle(shownAngle)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitAngle(shownAngle)
              if (event.key === 'Escape') cancelAngle()
            }}
          />
          <span className='shrink-0 text-muted-foreground'>°</span>
          <button
            type='button'
            aria-label='+0.1°'
            className='h-5 shrink-0 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => commitAngle(shownAngle + FINE_ROTATION_STEP)}
          >
            +0.1°
          </button>
          <button
            type='button'
            aria-label={t('inspector.rotation.reset')}
            className='h-5 shrink-0 rounded px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => commitAngle(0)}
          >
            0°
          </button>
        </div>
      )}
      {warpOpen && !warpDisabled && (
        <div className='flex items-center gap-1 border-t border-border/60 pt-1.5 text-[11px]'>
          <span className='shrink-0 text-muted-foreground'>{t('inspector.curve.title')}</span>
          <div
            role='group'
            aria-label={t('inspector.curve.style')}
            className='flex shrink-0 gap-px rounded-md border border-input bg-background p-px'
          >
            {(['arc', 'wave'] as const).map((style) => (
              <button
                key={style}
                type='button'
                aria-pressed={shownWarp.style === style}
                className={cn(
                  'h-5 rounded-[calc(var(--radius-md)-2px)] px-1.5 text-muted-foreground hover:text-foreground',
                  shownWarp.style === style &&
                    'bg-primary text-primary-foreground hover:text-primary-foreground',
                )}
                onClick={() =>
                  shownWarp.bend === 0
                    ? setWarpDraft({ style, bend: 0 })
                    : commitWarp(style, shownWarp.bend)
                }
              >
                {t(`inspector.curve.${style}`)}
              </button>
            ))}
          </div>
          <input
            type='range'
            aria-label={t('inspector.curve.amount')}
            min={WARP_BEND_MIN}
            max={WARP_BEND_MAX}
            step={WARP_BEND_STEP}
            value={shownWarp.bend}
            className='min-w-0 grow'
            onChange={(event) => previewBend(shownWarp.style, Number(event.target.value))}
            onPointerUp={() => commitWarp(shownWarp.style, shownWarp.bend)}
            onKeyUp={(event) => {
              if (event.key === 'Escape') cancelWarp()
              else commitWarp(shownWarp.style, shownWarp.bend)
            }}
          />
          <input
            type='number'
            aria-label={t('inspector.curve.amount')}
            min={WARP_BEND_MIN}
            max={WARP_BEND_MAX}
            step={WARP_BEND_STEP}
            value={shownWarp.bend}
            className='h-5 w-14 shrink-0 rounded border border-input bg-background px-1 text-right'
            onChange={(event) => previewBend(shownWarp.style, Number(event.target.value))}
            onBlur={() => commitWarp(shownWarp.style, shownWarp.bend)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitWarp(shownWarp.style, shownWarp.bend)
              if (event.key === 'Escape') cancelWarp()
            }}
          />
          <button
            type='button'
            aria-label={t('inspector.curve.straight')}
            className='h-5 shrink-0 rounded px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'
            onClick={() => commitWarp(shownWarp.style, 0)}
          >
            {t('inspector.curve.straight')}
          </button>
        </div>
      )}
      {vectorTool && single && (tool !== 'balloon_vectors' || balloonAncestor) && (
        <div className='flex flex-wrap items-center gap-1 border-t border-border/60 pt-1.5 text-[11px]'>
          {tool === 'balloon_vectors' && (
            <Toggle
              size='sm'
              aria-label={t('inspector.vectors.link')}
              className='h-5 px-1.5 text-[11px] text-muted-foreground data-[pressed]:bg-primary data-[pressed]:text-primary-foreground'
              pressed={vectorLink}
              onPressedChange={setVectorLink}
            >
              {t('inspector.vectors.link')}
            </Toggle>
          )}
          {(
            [
              ['smooth', t('inspector.vectors.smooth')],
              ['corner', t('inspector.vectors.corner')],
              ['add', t('inspector.vectors.addNode')],
              ['delete', t('inspector.vectors.deleteNode')],
            ] as const
          ).map(([action, label]) => (
            <button
              key={action}
              type='button'
              className='h-5 rounded px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'
              onClick={() => send(commands.vectorAction, action)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {(contrastRun.isPending || contrast) && (
        <div className='border-t border-border/60 pt-1.5 text-[11px]'>
          {contrastRun.isPending ? (
            <p className='text-muted-foreground'>{t('story.contrast.checking')}</p>
          ) : contrast ? (
            <>
              <p className='mb-1 font-semibold'>
                {t(
                  contrast.current.trim() === contrast.other.trim()
                    ? 'story.contrast.matches'
                    : 'story.contrast.differs',
                )}
              </p>
              <p className='text-muted-foreground'>
                {t('story.contrast.current')}: {contrast.current || t('story.contrast.empty')}
              </p>
              <p className='mb-1.5'>
                {t('story.contrast.other')}: {contrast.other || t('story.contrast.empty')}
              </p>
              <div className='flex gap-1'>
                <button
                  type='button'
                  className='h-5 rounded bg-primary px-1.5 text-primary-foreground hover:bg-primary/90'
                  onClick={() => {
                    if (contrastBlock) {
                      send(
                        contrastField === 'source' ? setSourceText : setText,
                        contrastBlock.id,
                        contrast.other,
                      )
                    }
                    setContrast(null)
                  }}
                >
                  {t('story.contrast.use')}
                </button>
                <button
                  type='button'
                  className='h-5 rounded px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'
                  onClick={() => setContrast(null)}
                >
                  {t('story.contrast.keep')}
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}
      {customizing && (
        <div className='border-t border-border/60 pt-1.5'>
          <TypeBarCustomize
            profile={profile}
            onProfileChange={(next) => setChosenProfile(next === defaultProfile ? null : next)}
            onDone={() => setCustomizing(false)}
          />
        </div>
      )}
    </ContextBar>
  )
}

/** A family the font list hasn't loaded, so the default still shows. */
function placeholderFamily(name: string): FontFamily {
  return {
    name,
    faces: [{ post_script_name: name, weight: 400, weight_range: null, italic: false }],
    source: 'system',
    file: null,
  }
}

const CHAR_KEYS: CharKey[] = [
  'family',
  'weight',
  'italic',
  'size',
  'fill',
  'stroke',
  'stroke_width',
  'orientation',
  'emphasis',
  'tracking',
]

const CASES: ('uppercase' | 'sentence')[] = ['uppercase', 'sentence']
const OPACITIES = ['100', '75', '50', '25']
const ROLES: Role[] = ['text', 'narration', 'sfx']
const ORIENTATIONS: Orientation[] = ['mixed', 'upright', 'sideways', 'tate_chu_yoko']
/** CSS's marks in its order, each filled and then open. */
const EMPHASES: Emphasis[] = [
  'none',
  'dot',
  'open_dot',
  'circle',
  'open_circle',
  'double_circle',
  'open_double_circle',
  'triangle',
  'open_triangle',
  'sesame',
  'open_sesame',
]

/** A small column showing how `value` stands its characters, set by the browser's own CSS; smaller
 * still when `compact`, as a cell's button shows it. Upright's two letters are stacked as lines,
 * since CSS's upright gives each a full vertical advance, which stood them half again as tall as
 * the other samples; tate-chu-yoko's two digits share a cell under a kana, so they read as set
 * across a column rather than as a plain number. */
function OrientationSample({ value, compact }: { value: Orientation; compact: boolean }) {
  const [lead, text, style] = {
    mixed: ['', 'あA', {}],
    upright: [
      '',
      'A\nB',
      {
        display: 'inline-block',
        writingMode: 'horizontal-tb',
        whiteSpace: 'pre',
        lineHeight: 0.85,
        textAlign: 'center',
      },
    ],
    sideways: ['', 'AB', { textOrientation: 'sideways' }],
    tate_chu_yoko: ['あ', '12', { textCombineUpright: 'all' }],
  }[value] as [string, string, CSSProperties]
  return (
    <span
      aria-hidden='true'
      className={cn(
        'leading-none [writing-mode:vertical-rl]',
        compact ? 'text-[8px]' : 'text-[9px]',
      )}
    >
      {lead}
      <span style={style}>{text}</span>
    </span>
  )
}

/** A character with `value`'s mark on its right, as a column sets it, by the browser's own CSS;
 * smaller when `compact`, as a cell's button shows it. */
function EmphasisSample({ value, compact }: { value: Emphasis; compact: boolean }) {
  const shape = value.replace('open_', '').replace('_', '-')
  const mark =
    value === 'none' ? 'none' : `${value.startsWith('open_') ? 'open' : 'filled'} ${shape}`
  return (
    <span
      aria-hidden='true'
      style={{ textEmphasis: mark, textEmphasisPosition: 'over right' }}
      className={cn(
        'leading-none [writing-mode:vertical-rl]',
        compact ? 'text-[8px]' : 'text-[11px]',
      )}
    >
      字
    </span>
  )
}

/** A button of a cell that picks one of `values` from a menu, each shown by its sample and its
 * name, as a select does; it shows the chosen one's sample, compact, and is pressed for any but
 * `unset`. A `null` value is one the selection doesn't share, which shows `unset`'s sample and picks
 * none. */
function SampleMenu<T extends string>({
  label,
  values,
  value,
  unset,
  disabled,
  name,
  sample,
  onPick,
}: {
  label: string
  values: T[]
  value: T | null
  unset: T
  disabled?: boolean
  name: (value: T) => string
  sample: (value: T, compact: boolean) => ReactNode
  onPick: (value: T) => void
}) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              disabled={disabled}
              data-active={value !== null && value !== unset}
              className='flex items-center justify-center gap-px text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40 data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary/90'
            />
          }
        >
          {sample(value ?? unset, true)}
          <ChevronDown className='shrink-0' />
        </TooltipTrigger>
        <TooltipContent>
          {label}
          {value !== null && <span className='ml-2 opacity-60'>{name(value)}</span>}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align='start' className={menuList}>
        <DropdownMenuRadioGroup value={value ?? ''} onValueChange={(next) => onPick(next as T)}>
          {values.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className={cn(menuItem, 'gap-2')}>
              {/* Each sample starts at the column's start, so a character without a mark stands
                where the marked ones do. */}
              <span className='grid w-4 shrink-0 items-center justify-items-start'>
                {sample(option, false)}
              </span>
              {name(option)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What every character of `texts` shares, each span's marks over its text's style, and the values
 * they don't, which it leaves empty, as the canvas reports a typed selection's. */
function sharedChars(texts: Text[]): { chars: CharStyle; mixed: CharKey[] } {
  const styles: CharStyle[] = texts.flatMap((text) => {
    const base = text.style?.chars ?? {}
    const spans = text.content?.length ? text.content : [{ insert: '' }]
    return spans.map((span) => ({
      ...base,
      ...Object.fromEntries(
        Object.entries(span.attributes ?? {}).filter(([, value]) => value != null),
      ),
    }))
  })
  const [first, ...rest] = styles
  if (!first) return { chars: {}, mixed: [] }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const mixed = CHAR_KEYS.filter((key) => rest.some((style) => !same(style[key], first[key])))
  const chars: CharStyle = { ...first }
  for (const key of mixed) delete chars[key]
  return { chars, mixed }
}

/** Whether `family` has no bold face for text as upright or `italic` as it is, and no italic one:
 * a text takes a face of its slant first. */
function fauxStyles(family: FontFamily | undefined, italic: boolean) {
  if (!family) return { bold: false, italic: false }
  const styled = family.faces.filter((face) => face.italic === italic)
  return {
    bold: !(styled.length ? styled : family.faces).some((face) => heaviest(face) >= SEMIBOLD),
    italic: !family.faces.some((face) => face.italic),
  }
}

function nearestFontWeight(weights: number[], target: number): number {
  return weights.reduce(
    (nearest, weight) =>
      Math.abs(weight - target) < Math.abs(nearest - target) ? weight : nearest,
    weights[0] ?? target,
  )
}

function sameFont(left: string, right: string): boolean {
  const normalize = (value: string) =>
    value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  return normalize(left) === normalize(right)
}

/** The font sizes the size field lists, as Photoshop's options bar does. */
const fontSizes = [8, 9, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72, 96]
/** The smallest size the field takes, and Photoshop's largest. */
const MIN_SIZE = 0.5
const MAX_SIZE = 1296
/** Leading as a multiple of the size: the renderer's Auto, which is Photoshop's 120%, and the
 * least and most the field takes. */
const AUTO_LEADING = 1.2
const MIN_LEADING = 0.5
const MAX_LEADING = 5
/** The leadings the field lists, in percent of the size. */
const leadings = [80, 90, 100, 110, 120, 130, 140, 150, 175, 200]
/** Tracking in thousandths of an em: Photoshop's range, and the values its field lists. */
const MIN_TRACKING = -1000
const MAX_TRACKING = 10000
const trackings = [-100, -75, -50, -25, -10, 0, 10, 25, 50, 75, 100, 200]
/** The style a number gives, kept within what its field takes: a size, leading as a multiple of the
 * size, and tracking. */
const sizeStyle = (size: number): TextStyle => ({
  chars: { size: clamp(size, MIN_SIZE, MAX_SIZE) },
})
const leadingStyle = (leading: number): TextStyle => ({
  line_height: Math.round(clamp(leading, MIN_LEADING, MAX_LEADING) * 1000) / 1000,
})
const trackingStyle = (tracking: number): TextStyle => ({
  chars: { tracking: clamp(tracking, MIN_TRACKING, MAX_TRACKING) },
})
/** How far each of Photoshop's type keys steps its value: the size a pixel, leading two pixels of
 * the size, and tracking 20 thousandths of an em. */
const steps = {
  biggerType: 1,
  smallerType: -1,
  looserLeading: 2,
  tighterLeading: -2,
  looserTracking: 20,
  tighterTracking: -20,
} as const
/** The alignment each alignment key sets. */
const aligns = { alignStart: 'start', alignCenter: 'center', alignEnd: 'end' } as const
/** The border widths the width field lists. */
const borderWidths = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32]
