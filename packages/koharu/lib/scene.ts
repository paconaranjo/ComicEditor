'use client'

import {
  commands,
  type Change,
  type CharStyle,
  type CorrectionRule,
  type Face,
  type GlossaryTerm,
  type Kernel,
  type Layer,
  type LayerId,
  type MemoryEntry,
  type Op,
  type PageId,
  type PathFit,
  type Projection,
  type Reference,
  type Role,
  type TextStyle,
  type Value,
  type Warp,
} from '@koharu/ipc/protocol'

import { recaseSpans, type TextCase } from './case'
import {
  isBlockLayer,
  isTextLayer,
  letteringOf,
  removableLayers,
  type Move,
  type Part,
} from './document'
import { endPreview, preview } from './preview'
import type { Faces } from './styles'

/** The panels' edits, each one undo step through the scene's own `edit`, labelled by a key the
 * History panel translates. */

async function edit(label: string, ops: Op[]): Promise<Change> {
  await endPreview()
  return commands.edit({ label, ops })
}

/** Shows, hides, or fades layers. */
export function setVisibility(
  layers: LayerId[],
  visible: boolean | null,
  opacity: number | null,
): Promise<Change> {
  const patch: { [key in string]: Value } = {}
  if (visible !== null) patch.visible = visible
  if (opacity !== null) patch.opacity = opacity
  return edit(
    'set_visibility',
    layers.map((layer) => ({ op: 'update_layer', layer, patch })),
  )
}

/** Shows or hides a block's part: a hidden mask stops limiting the clean-up, and a hidden clean-up
 * shows the original. */
export function setPartVisibility(block: LayerId, part: Part, visible: boolean): Promise<Change> {
  return edit('set_visibility', [
    { op: 'update_layer', layer: block, patch: { [part]: { visible } } },
  ])
}

export function setLocked(layers: LayerId[], locked: boolean): Promise<Change> {
  return edit(
    'set_locked',
    layers.map((layer) => ({ op: 'update_layer', layer, patch: { locked } })),
  )
}

export function deleteLayers(layers: LayerId[]): Promise<Change> {
  return edit(
    'delete_layers',
    layers.map((layer) => ({ op: 'remove_layer', layer })),
  )
}

/** What Delete does when the page has the keys: deletes the selected layers with those inside
 * them, leaving the locked ones, since the scene refuses a whole edit that removes one. A block's
 * selected part goes only with its block; the eraser clears a clean-up, and hiding a mask stops it
 * limiting the clean-up. */
export async function deleteSelection(selected: LayerId[], layers: Layer[]): Promise<void> {
  const removable = removableLayers(layers, selected)
  if (removable.length) await deleteLayers(removable)
}

/** Moves layers in one undo step, each under its parent, or to the page's top level, at its
 * index counted after it's taken out, in order, as a drop in the Layers panel places them. */
export function moveLayers(moves: Move[]): Promise<Change> {
  return edit(
    'move_layer',
    moves.map(({ layer, parent, index }) => ({ op: 'move_layer', layer, parent, index })),
  )
}

/** A text layer's text, or a block's translation. */
export function setText(layer: LayerId, text: string): Promise<Change> {
  return edit('set_text', [{ op: 'set_text', layer, text }])
}

/** A block's source text, as OCR would have read it. */
export function setSourceText(layer: LayerId, text: string): Promise<Change> {
  return edit('set_source_text', [
    { op: 'update_layer', layer, patch: { source: { content: text } } },
  ])
}

/** The ops merging `style`, a `TextStyle` patch, into each layer's lettering: a text's own style,
 * and a block's translation's, which is what it draws; with `marks`, the characters marked with a
 * value it sets drop it. */
function restyled(layers: Layer[], style: TextStyle, marks: boolean): Op[] {
  const keys = Object.keys(style.chars ?? {}) as (keyof CharStyle)[]
  return layers
    .filter((layer) => isTextLayer(layer) || isBlockLayer(layer))
    .flatMap((layer): Op[] => {
      const patch: Value = isBlockLayer(layer) ? { translation: { style } } : { style }
      const restyle: Op = { op: 'update_layer', layer: layer.id, patch }
      const spans = letteringOf(layer)?.content ?? []
      const marked = spans.some((span) => keys.some((key) => span.attributes?.[key] != null))
      if (!marks || !marked) return [restyle]
      const unmarked = spans.map(({ attributes, ...span }) => ({
        ...span,
        attributes: Object.fromEntries(
          Object.entries(attributes ?? {}).filter(
            ([key]) => !keys.includes(key as keyof CharStyle),
          ),
        ),
      }))
      return [restyle, { op: 'set_rich_text', layer: layer.id, spans: unmarked }]
    })
}

/** Merges `style` into each layer's lettering. A character value it sets is every character's, as
 * Photoshop styles a selected type layer, so the characters marked with their own drop it. A size
 * it sets is the size the text draws at, as in Photoshop and Clip Studio Paint, so a frame that
 * shrinks or grows its text stops fitting it, in the same step. */
export function setStyle(layers: Layer[], style: TextStyle): Promise<Change> {
  return edit('set_style', styled(layers, style))
}

/** Shows the page as `setStyle` would leave it, while a value of `style` is still being chosen. */
export function previewStyle(layers: Layer[], style: TextStyle): Promise<void> {
  return preview({ label: 'set_style', ops: styled(layers, style) })
}

/** The ops of `setStyle`. */
function styled(layers: Layer[], style: TextStyle): Op[] {
  const sized = style.chars?.size != null
  return [...restyled(layers, style, true), ...(sized ? refitted(layers, 'none') : [])]
}

/** Redefines this project's `kernel` in `script` as `face`, as Google Docs' Update 'Heading 1' to
 * match does: every text of that style takes it, and `layers`, which it was taken from, drop their
 * own font, weight, and italic, so they follow it. Their marked characters keep theirs. */
export function updateStyle(
  layers: Layer[],
  kernel: Kernel,
  script: string,
  face: Face,
): Promise<Change> {
  const own = { chars: { family: null, weight: null, italic: null } }
  return edit('update_style', [
    { op: 'update_meta', patch: { styles: { [kernel]: { [script]: face } } } },
    ...restyled(layers, own, false),
  ])
}

/** Replaces this project's styles with `styles`, Preferences', as Google Docs' Use my default
 * styles does. */
export function applyDefaultStyles(styles: Faces): Promise<Change> {
  return edit('use_default_styles', [
    { op: 'update_meta', patch: { styles: null } },
    { op: 'update_meta', patch: { styles } },
  ])
}

/** The ops of `setFit`. */
function refitted(layers: Layer[], fit: PathFit): Op[] {
  return layers.flatMap((layer): Op[] => {
    const frame = letteringOf(layer)?.frame
    if (typeof frame !== 'object' || (fit === 'none' && frame.box?.fit === 'grow')) return []
    const patch = { frame: { [frame.box ? 'box' : 'path']: { fit } } }
    return [
      {
        op: 'update_layer',
        layer: layer.id,
        patch: isBlockLayer(layer) ? { translation: patch } : patch,
      },
    ]
  })
}

/** Sets the fit of each layer's own frame, a box or a path: a text's, or a block's translation's.
 * Point text has no frame to fit, and a growing box draws its text at the set size already, so
 * `none` leaves it growing. */
export function setFit(layers: Layer[], fit: PathFit): Promise<Change> {
  return edit('update_layer', refitted(layers, fit))
}

/** Merges `patch`, a JSON Merge Patch, into each layer's lettering in one step: a text's own
 * values, a block's translation's. */
export function updateLettering(
  layers: Layer[],
  patch: { [key in string]: Value },
): Promise<Change> {
  return edit(
    'update_layer',
    layers.map((layer) => ({
      op: 'update_layer',
      layer: layer.id,
      patch: isBlockLayer(layer) ? { translation: patch } : patch,
    })),
  )
}

/** Turns layers by the page-space map `by` in one undo step: the fine
 * rotation control's confirmation, a text and, when linked, its balloon's
 * outline together. */
export function rotateLayers(layers: LayerId[], by: Projection): Promise<Change> {
  return edit(
    'rotate',
    layers.map((layer) => ({ op: 'transform_layer', layer, transform: by })),
  )
}

/** Shows the page as `rotateLayers` would leave it, while the angle is
 * still being chosen. */
export function previewRotation(layers: LayerId[], by: Projection): Promise<void> {
  return preview({
    label: 'rotate',
    ops: layers.map((layer) => ({ op: 'transform_layer', layer, transform: by })),
  })
}

/** The ops setting each layer's curve, or straightening it with `null`:
 * a text's own warp, and a block's translation's, which is what it draws. */
function warped(layers: Layer[], warp: Warp | null): Op[] {
  return layers
    .filter((layer) => isTextLayer(layer) || isBlockLayer(layer))
    .map((layer): Op => {
      const patch: Value = isBlockLayer(layer)
        ? { translation: { warp: warp && { ...warp } } }
        : { warp: warp && { ...warp } }
      return { op: 'update_layer', layer: layer.id, patch }
    })
}

/** Bends each layer's text on a curve, or straightens it, in one undo step. */
export function setWarp(layers: Layer[], warp: Warp | null): Promise<Change> {
  return edit('warp_text', warped(layers, warp))
}

/** Shows the page as `setWarp` would leave it, while the bend is chosen. */
export function previewWarp(layers: Layer[], warp: Warp | null): Promise<void> {
  return preview({ label: 'warp_text', ops: warped(layers, warp) })
}

export function deletePages(pages: PageId[]): Promise<Change> {
  return edit(
    'delete_pages',
    pages.map((page) => ({ op: 'remove_page', page })),
  )
}

/** Moves a page to `index`, counted after it's taken out. */
export function movePage(page: PageId, index: number): Promise<Change> {
  return edit('move_page', [{ op: 'move_page', page, index }])
}

/** Replaces this project's series glossary, which every translation applies. */
export function setGlossary(glossary: GlossaryTerm[]): Promise<Change> {
  return edit('set_glossary', [{ op: 'update_meta', patch: { glossary } }])
}

/** Replaces this project's translation memory, which repeated lines reuse. */
export function setMemory(memory: MemoryEntry[]): Promise<Change> {
  return edit('set_memory', [{ op: 'update_meta', patch: { memory } }])
}

/** An imported memory and the balloons it rewrites, as one edit, so one
 * undo takes the import back whole. */
export function importMemory(
  memory: MemoryEntry[],
  edits: { layer: LayerId; text: string }[],
): Promise<Change> {
  return edit('import_memory', [
    { op: 'update_meta', patch: { memory } },
    ...edits.map(({ layer, text }): Op => ({ op: 'set_text', layer, text })),
  ])
}

/** Texts rewritten by find-and-replace, a spelling suggestion, or the
 * persistent corrections applied by hand: one edit, so one undo takes the
 * whole batch back, however many pages it touched. */
export function replaceTexts(
  edits: { layer: LayerId; field: 'source' | 'translation'; text: string }[],
): Promise<Change> {
  return edit(
    'search_replace',
    edits.map(({ layer, field, text }): Op =>
      field === 'source'
        ? { op: 'update_layer', layer, patch: { source: { content: text } } }
        : { op: 'set_text', layer, text },
    ),
  )
}

/** Replaces this project's persistent corrections, which OCR and
 * translation apply themselves. */
export function setCorrections(corrections: CorrectionRule[]): Promise<Change> {
  return edit('set_corrections', [{ op: 'update_meta', patch: { corrections } }])
}

/** Sets or clears this project's linked reference edition, which the
 * transfer stage pairs its pages against. */
export function setReference(reference: Reference | null): Promise<Change> {
  return edit('set_reference', [{ op: 'update_meta', patch: { reference } }])
}

/** Marks a block's translation approved, or takes the approval back. */
/** Replaces a transferred pixel patch with its block's editable text:
 * the patch hides and the translation shows, written first where the
 * block kept none, as one undo step. */
export function substitutePatch(
  patch: LayerId,
  block: LayerId,
  text: string | null,
): Promise<Change> {
  const ops: Op[] = [{ op: 'update_layer', layer: patch, patch: { visible: false } }]
  if (text !== null) ops.push({ op: 'set_text', layer: block, text })
  ops.push({
    op: 'update_layer',
    layer: block,
    patch: { translation_hidden: false },
  })
  return edit('transfer_texts', ops)
}

export function setApproved(layer: LayerId, approved: boolean): Promise<Change> {
  return edit('update_layer', [{ op: 'update_layer', layer, patch: { approved } }])
}

/** Marks a block doubtful by hand, or takes the mark back. */
export function setDoubtful(layer: LayerId, doubtful: boolean): Promise<Change> {
  return edit('update_layer', [{ op: 'update_layer', layer, patch: { doubtful } }])
}

/** Replaces a block's kept alternative translations. */
export function setAlternatives(layer: LayerId, alternatives: string[]): Promise<Change> {
  return edit('update_layer', [{ op: 'update_layer', layer, patch: { alternatives } }])
}

/** Sets what each block's text is: dialogue, narration or a sound effect,
 * as the Layers panel and the PSD folders name it. */
export function setRole(layers: LayerId[], role: Role): Promise<Change> {
  return edit(
    'update_layer',
    layers.map((layer) => ({ op: 'update_layer', layer, patch: { role } })),
  )
}

/** Recases each text's lettering whole, a block's translation or a text
 * layer's own, keeping its spans' marks and the glossary's writing. */
export function setCase(
  layers: Layer[],
  mode: TextCase,
  glossary: GlossaryTerm[] = [],
): Promise<Change> {
  const ops = layers.flatMap((layer): Op[] => {
    const content = letteringOf(layer)?.content
    if (!content?.length) return []
    return [{ op: 'set_rich_text', layer: layer.id, spans: recaseSpans(content, mode, glossary) }]
  })
  return edit('set_text', ops)
}
