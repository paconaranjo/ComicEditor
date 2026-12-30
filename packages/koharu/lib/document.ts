import { questionedWords } from '@/lib/search'
import type { GlossaryTerm, Layer, LayerId, Text } from '@koharu/ipc/protocol'

export type TextLayer = Extract<Layer, { kind: 'text' }>
export type BlockLayer = Extract<Layer, { kind: 'block' }>

/** A layer and the containers above it, outermost first. */
export interface Placed {
  layer: Layer
  ancestors: Layer[]
}

export function isTextLayer(layer: Layer): layer is TextLayer {
  return layer.kind === 'text'
}

export function isBlockLayer(layer: Layer): layer is BlockLayer {
  return layer.kind === 'block'
}

/** Whether a layer holds others: a group, a panel, or a balloon. */
export function isContainer(layer: Layer): boolean {
  return layer.kind === 'group' || layer.kind === 'panel' || layer.kind === 'balloon'
}

/** The lettering a layer draws: a text's own, or a block's translation, which starts as its source
 * without the words. */
export function letteringOf(layer: Layer): Text | null {
  if (isTextLayer(layer)) return layer
  if (isBlockLayer(layer)) return layer.translation ?? { ...layer.source, content: [] }
  return null
}

/** Every layer of `layers` and their children, parents first, in drawing order. */
export function walkLayers(layers: Layer[], ancestors: Layer[] = []): Placed[] {
  return layers.flatMap((layer) => [
    { layer, ancestors },
    ...walkLayers(layer.children ?? [], [...ancestors, layer]),
  ])
}

/** The rows the Layers panel lists: the scene's order as it stands, which detection lays out in
 * the selected reading order — western left to right, manga right to left, rows top to bottom
 * either way — so the first panel read heads the list, its balloons and texts under it, as the
 * Story panel lists its texts and as `numbering` counts them. Not Photoshop's topmost-first:
 * reversing each level would put the last panel read first and the numbers descending. */
export function layerRows(layers: Layer[]): { placed: Placed; depth: number }[] {
  return walkLayers(layers).map((placed) => ({ placed, depth: placed.ancestors.length }))
}

/** What Select All Layers selects: every layer, those inside panels, balloons, and groups among
 * them, as Photoshop's selects every layer, but the masks, which Photoshop keeps on their layer. */
export function allLayers(layers: Layer[]): LayerId[] {
  return walkLayers(layers)
    .filter(({ layer }) => layer.kind !== 'mask')
    .map(({ layer }) => layer.id)
}

/** Each panel's and text's simple number on a page, derived from the scene's order, so
 * deleting or moving a layer renumbers the rest with nothing stored to keep in step. Panels
 * count 1, 2, 3 among themselves and texts 1, 2, 3 among themselves; balloons carry no
 * number. A group is no container here: what's in it counts where the group sits. Hidden
 * layers count too, so every surface shows the same label for a layer. The scene derives
 * the same numbers in Rust for the canvas and the PSD export. */
export function numbering(layers: Layer[]): Map<LayerId, string> {
  const labels = new Map<LayerId, string>()
  let panels = 0
  let texts = 0
  const walk = (layers: Layer[]) => {
    for (const layer of layers) {
      if (layer.kind === 'panel') {
        panels += 1
        labels.set(layer.id, String(panels))
      } else if (layer.kind === 'block' || layer.kind === 'text') {
        texts += 1
        labels.set(layer.id, String(texts))
      }
      walk(layer.children ?? [])
    }
  }
  walk(layers)
  return labels
}

/** Each text's panel number, for the Story placement «Panel 5 · Text 4»; a text outside
 * every panel has no entry. */
export function panelOf(layers: Layer[]): Map<LayerId, string> {
  const panels = new Map<LayerId, string>()
  const labels = numbering(layers)
  const walk = (layers: Layer[], panel: string | null) => {
    for (const layer of layers) {
      const own = layer.kind === 'panel' ? (labels.get(layer.id) ?? null) : panel
      if ((layer.kind === 'block' || layer.kind === 'text') && own) panels.set(layer.id, own)
      walk(layer.children ?? [], own)
    }
  }
  walk(layers, null)
  return panels
}
/** Whether any panel on the page holds no text, hidden texts included. */
export function hasEmptyPanel(layers: Layer[]): boolean {
  const holds = (layer: Layer): boolean =>
    layer.kind === 'block' || layer.kind === 'text' || (layer.children ?? []).some(holds)
  return walkLayers(layers).some(({ layer }) => layer.kind === 'panel' && !holds(layer))
}

export function findLayer(layers: Layer[], id: LayerId): Placed | undefined {
  return walkLayers(layers).find((placed) => placed.layer.id === id)
}

/** The page's layers among `selected`, in drawing order, leaving out those inside another, which
 * go where it goes. */
export function outermostLayers(layers: Layer[], selected: LayerId[]): LayerId[] {
  return walkLayers(layers)
    .filter(
      ({ layer, ancestors }) =>
        selected.includes(layer.id) && !ancestors.some(({ id }) => selected.includes(id)),
    )
    .map(({ layer }) => layer.id)
}

/** A block's own picture layers: its clean-up, and the mask it shows through. */
export type Part = 'cleanup' | 'mask'

/** Where a drag over a Layers row puts what it carries: before the row's layer in the scene,
 * after it, or into it, as its last children, which draw on top. */
export interface Drop {
  target: LayerId
  zone: 'before' | 'after' | 'inside'
}

/** One `move_layer`: the layer under `parent`, or the page's top level, at `index` counted after
 * it's taken out. */
export interface Move {
  layer: LayerId
  parent: LayerId | null
  index: number
}

/** Whether a layer of the kind `child` may sit in one of the kind `parent`, or on the page for
 * `null`, as the scene allows: a page, a group, and a panel hold any layer but a mask, and a
 * balloon holds blocks and text layers. */
export function mayHold(parent: Layer['kind'] | null, child: Layer['kind']): boolean {
  if (child === 'mask') return false
  if (parent === null || parent === 'group' || parent === 'panel') return true
  return parent === 'balloon' && (child === 'block' || child === 'text')
}

/** The moves putting `dragged`, in their order, at `drop`, one after another; `null` where the
 * scene wouldn't let them go: into themselves, under a locked layer, into a kind that can't hold
 * them, or a locked one moving. Each move's index counts the parent's children as the moves
 * before it left them. */
export function dropMoves(layers: Layer[], dragged: LayerId[], drop: Drop): Move[] | null {
  const target = findLayer(layers, drop.target)
  if (!target) return null
  const chain = [...target.ancestors, target.layer].map((layer) => layer.id)
  if (dragged.some((id) => chain.includes(id))) return null
  const parentPlaced =
    drop.zone === 'inside'
      ? target
      : target.ancestors.length
        ? { layer: target.ancestors.at(-1)!, ancestors: target.ancestors.slice(0, -1) }
        : null
  if (parentPlaced && isLockedLayer(parentPlaced)) return null
  const parent = parentPlaced?.layer ?? null
  for (const id of dragged) {
    const placed = findLayer(layers, id)
    if (!placed || isLockedLayer(placed) || !mayHold(parent?.kind ?? null, placed.layer.kind)) {
      return null
    }
  }
  const before = (parent ? (parent.children ?? []) : layers).map((layer) => layer.id)
  let children = [...before]
  const moves: Move[] = []
  for (const [order, id] of dragged.entries()) {
    children = children.filter((child) => child !== id)
    const index =
      order > 0
        ? children.indexOf(dragged[order - 1]!) + 1
        : drop.zone === 'inside'
          ? children.length
          : children.indexOf(drop.target) + (drop.zone === 'after' ? 1 : 0)
    children.splice(index, 0, id)
    moves.push({ layer: id, parent: parent?.id ?? null, index })
  }
  const unchanged =
    children.length === before.length && children.every((id, at) => id === before[at])
  return unchanged ? [] : moves
}

/** A layer's own children, or none. */
export function layerChildren(layer: Layer): Layer[] {
  return layer.children ?? []
}

/** The selection with each container replaced by the layers inside it. */
export function expandLayerSelection(layers: Layer[], selected: LayerId[]): LayerId[] {
  const result: LayerId[] = []
  const visit = (layer: Layer) => {
    if (isContainer(layer)) {
      for (const child of layerChildren(layer)) visit(child)
    } else if (!result.includes(layer.id)) {
      result.push(layer.id)
    }
  }
  for (const id of selected) {
    const placed = findLayer(layers, id)
    if (placed) visit(placed.layer)
  }
  return result
}

/** Whether a layer shows, and how opaque, with the containers above it. */
export function effectiveLayerVisibility({ layer, ancestors }: Placed) {
  let visible = layer.visible
  let opacity = layer.opacity
  for (const ancestor of ancestors) {
    visible &&= ancestor.visible
    opacity *= ancestor.opacity
  }
  return { visible, opacity }
}

/** Whether a layer or a container above it is locked. */
export function isLockedLayer({ layer, ancestors }: Placed): boolean {
  return layer.locked || ancestors.some((ancestor) => ancestor.locked)
}

/** Whether the scene lets a layer be deleted: neither it, a layer above it, nor one inside it is
 * locked. The scene's `remove_layer` refuses a layer holding a lock, as Photoshop won't delete a
 * group holding a locked layer. */
export function isRemovableLayer(placed: Placed): boolean {
  const inside = walkLayers(placed.layer.children ?? [])
  return !isLockedLayer(placed) && !inside.some(({ layer }) => layer.locked)
}

/** What deleting `selected` removes: the outermost of those the scene lets go, so a selected
 * layer still goes when the group it's in can't. */
export function removableLayers(layers: Layer[], selected: LayerId[]): LayerId[] {
  const removable = selected.filter((id) => {
    const placed = findLayer(layers, id)
    return placed && isRemovableLayer(placed)
  })
  return outermostLayers(layers, removable)
}

/** The layers each item of the Layers panel's menu acts on, none where it has nothing to do. The scene
 * refuses a whole edit over one layer whose lock stands in the way, so each leaves out what its edit
 * couldn't change. */
export interface LayerActions {
  /** The text blocks among the selected layers or inside them. */
  blocks: LayerId[]
  show: LayerId[]
  /** The outermost, since what's inside one is hidden with it. */
  hide: LayerId[]
  /** The outermost, since what's inside one is locked with it. */
  lock: LayerId[]
  /** A parent before its children, whose locks come off only once its own has. */
  unlock: LayerId[]
  remove: LayerId[]
}

/** What the Layers panel's menu can do with `selected`. */
export function layerActions(layers: Layer[], selected: LayerId[]): LayerActions {
  const all = walkLayers(layers)
  const among = (ids: LayerId[]) => all.filter(({ layer }) => ids.includes(layer.id))
  const ids = (placed: Placed[]) => placed.map(({ layer }) => layer.id)
  const chosen = among(selected)
  const outermost = among(outermostLayers(layers, selected))
  const leaves = among(expandLayerSelection(layers, selected))
  const unlockable = chosen.filter(({ layer, ancestors }) => {
    const lockedAbove = ancestors.filter((ancestor) => ancestor.locked)
    return layer.locked && lockedAbove.every(({ id }) => selected.includes(id))
  })
  return {
    blocks: ids(leaves.filter((leaf) => isBlockLayer(leaf.layer) && !isLockedLayer(leaf))),
    show: ids(chosen.filter(({ layer }) => !layer.visible)),
    hide: ids(outermost.filter(({ layer }) => layer.visible)),
    lock: ids(outermost.filter((placed) => !isLockedLayer(placed))),
    unlock: ids(unlockable),
    remove: removableLayers(layers, selected),
  }
}

/** A rich text's characters. */
export function plainText(text: Text | null | undefined): string {
  return (text?.content ?? []).map((span) => span.insert).join('')
}

/** A block's review state, derived from what it holds: locked wins as protected, then a blank
 * source is pending, a source without a translation is untranslated, a translation copied from
 * the source is doubtful, and any other translation counts as translated. A stored approval
 * wins over all of them. */
export type BlockStatus =
  | 'pending'
  | 'untranslated'
  | 'doubtful'
  | 'translated'
  | 'approved'
  | 'protected'

export function blockStatus(layer: BlockLayer, locked: boolean): BlockStatus {
  const source = plainText(layer.source).trim()
  const translation = plainText(layer.translation).trim()
  // A reviewer's approval wins over every derived state, lock included,
  // and over a doubtful mark kept beside it.
  if (layer.approved && translation) return 'approved'
  // A doubtful mark by hand wins over the derived states under it, so the
  // legend and its filter show the block as the reviewer left it.
  if (layer.doubtful) return 'doubtful'
  if (locked) return 'protected'
  // A translation without a source was passed in as it stands, as a
  // reference transfer leaves a block it created: translated, to review.
  if (!source) return translation ? 'translated' : 'pending'
  if (!translation) return 'untranslated'
  return translation.toLocaleLowerCase() === source.toLocaleLowerCase() ? 'doubtful' : 'translated'
}

/** The mean confidence the recognizer reported for a block's source,
 * 0..1, or null when it reported none: no confidence is invented for a
 * recognizer that does not give one. */
export function ocrConfidence(layer: BlockLayer): number | null {
  const held = layer.attributes?.ocr?.confidence
  if (!held || typeof held !== 'object' || Array.isArray(held)) return null
  const mean = (held as { mean?: unknown }).mean
  return typeof mean === 'number' ? mean : null
}

/** A consistency problem a reviewer should look at, beyond the block's status. */
export type ReviewIssue =
  | 'inconsistent'
  | 'glossary'
  | 'sameAsSource'
  | 'ocrLow'
  | 'ocrWord'
  | 'longTranslation'
  | 'numberMismatch'
  | 'punctuation'

const normalized = (text: string) => text.trim().replace(/\s+/g, ' ').toLocaleLowerCase()

/** The numbers a text carries, as values: a decimal comma and a decimal
 * point are the same number, and so are `007` and `7`, so only a number
 * truly changed, dropped or invented is questioned. Sorted, because a
 * translation may move a number within its sentence. */
const numbersIn = (text: string): string[] =>
  (text.match(/\d+(?:[.,]\d+)?/g) ?? [])
    .map((held) => String(Number(held.replace(',', '.'))))
    .sort()

/** The closing marks a text ends with, quotes and brackets aside: the
 * question, exclamation or trailing-off a translation should keep. Three
 * dots and the ellipsis character are the same trailing-off. */
const closingMarks = (text: string): string =>
  (text.trim().match(/((?:\.\.\.|[?!…])+)["'»”’)]*$/)?.[1] ?? '').replaceAll('...', '…')

/** The issues in one page's blocks: the same source translated two ways on the
 * page, a glossary term present in the source whose target (or protected
 * spelling) is missing from the translation, and a translation copied from
 * its source. Approved blocks are settled and report nothing. */
export function reviewIssues(
  blocks: BlockLayer[],
  glossary: GlossaryTerm[] | undefined,
): Map<LayerId, ReviewIssue[]> {
  const issues = new Map<LayerId, ReviewIssue[]>()
  const add = (id: LayerId, issue: ReviewIssue) => {
    const held = issues.get(id) ?? []
    if (!held.includes(issue)) issues.set(id, [...held, issue])
  }
  const bySource = new Map<string, Set<string>>()
  for (const block of blocks) {
    const source = normalized(plainText(block.source))
    const translation = normalized(plainText(block.translation))
    if (!source || !translation) continue
    bySource.set(source, (bySource.get(source) ?? new Set()).add(translation))
  }
  for (const block of blocks) {
    if (block.approved) continue
    const source = plainText(block.source)
    const translation = plainText(block.translation)
    if (!source.trim()) continue
    // The recognizer's own doubt, and words no dictionary knows: both
    // question the source before any translation exists to compare.
    const confidence = ocrConfidence(block)
    if (confidence !== null && confidence < 0.8) add(block.id, 'ocrLow')
    if (questionedWords(source).length) add(block.id, 'ocrWord')
    if (!translation.trim()) continue
    if ((bySource.get(normalized(source))?.size ?? 0) > 1) add(block.id, 'inconsistent')
    if (normalized(source) === normalized(translation)) add(block.id, 'sameAsSource')
    // Far longer than the source: at least three fifths again and thirty
    // characters more, on a source long enough for the ratio to mean
    // something, so a short line freely rendered is never questioned.
    const sourceLength = normalized(source).length
    const translationLength = normalized(translation).length
    if (
      sourceLength >= 20 &&
      translationLength >= sourceLength + 30 &&
      translationLength >= sourceLength * 1.6
    ) {
      add(block.id, 'longTranslation')
    }
    if (numbersIn(source).join(' ') !== numbersIn(translation).join(' ')) {
      add(block.id, 'numberMismatch')
    }
    const marks = closingMarks(source)
    if (marks && ![...marks].every((mark) => closingMarks(translation).includes(mark))) {
      add(block.id, 'punctuation')
    }
    for (const term of glossary ?? []) {
      if (!normalized(source).includes(normalized(term.source))) continue
      const wanted = term.protected ? term.source : (term.target ?? '')
      if (wanted && !normalized(translation).includes(normalized(wanted))) {
        add(block.id, 'glossary')
      }
    }
  }
  return issues
}

/** The blocks whose effective opacity is under 100%, as an export would
 * draw them semitransparent: their own opacity or a container's, set from
 * Layers. Hidden blocks are left out, as they don't reach the export. */
export function translucentBlocks(
  layers: Layer[],
): { id: LayerId; number: string; opacity: number }[] {
  const labels = numbering(layers)
  return walkLayers(layers).flatMap((placed) => {
    if (!isBlockLayer(placed.layer)) return []
    const { visible, opacity } = effectiveLayerVisibility(placed)
    return visible && opacity < 0.999
      ? [{ id: placed.layer.id, number: labels.get(placed.layer.id) ?? '', opacity }]
      : []
  })
}
