/** Pairing the project's pages with a linked reference edition's, by
 * order: work page `i` pairs with reference page `i + offset`, so a
 * reference with an extra cover pairs at offset 1 and one missing its
 * cover at -1. A work page whose pair falls outside the reference is
 * left unpaired, never forced. */

import type { Role, Text } from '@koharu/ipc/protocol'

export interface ReferenceRow {
  /** The work page's index in the project. */
  work: number
  /** The paired reference page's name, or null when it has none. */
  reference: string | null
}

export function pairPages(
  workCount: number,
  referencePages: readonly string[],
  offset: number,
): ReferenceRow[] {
  return Array.from({ length: workCount }, (_, work) => ({
    work,
    reference: referencePages[work + offset] ?? null,
  }))
}

/** How many reference pages no work page pairs with, at this offset. */
export function unpairedReference(
  workCount: number,
  referencePages: readonly string[],
  offset: number,
): number {
  const paired = pairPages(workCount, referencePages, offset).filter(
    (row) => row.reference !== null,
  ).length
  return referencePages.length - paired
}

/** Where a reference page's corners land on its work page, in
 * work-page fractions: top-left, top-right, bottom-right, bottom-left. */
export type Corners = [[number, number], [number, number], [number, number], [number, number]]

/** The unaligned placement: the reference stretched over the whole
 * work page. Reset returns here. */
export const IDENTITY_CORNERS: Corners = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
]

/** The alignment traffic light: green passes in batch, amber asks for
 * review, red stays out of the batch until resolved. */
export type ConfidenceLevel = 'green' | 'amber' | 'red'

export function confidenceLevel(confidence: number): ConfidenceLevel {
  if (confidence >= 95) return 'green'
  if (confidence >= 80) return 'amber'
  return 'red'
}

/** The CSS `matrix3d` laying an element of `width`×`height` (the
 * reference preview at the work page's size) onto `corners`, as a
 * homography: dragging a corner deforms the whole page in live. */
export function cornersMatrix(corners: Corners, width: number, height: number): string {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners.map(
    ([x, y]) => [x * width, y * height] as [number, number],
  )
  // Homography from the unit square, solved in closed form.
  const dx1 = x1 - x2
  const dx2 = x3 - x2
  const dx3 = x0 - x1 + x2 - x3
  const dy1 = y1 - y2
  const dy2 = y3 - y2
  const dy3 = y0 - y1 + y2 - y3
  const denominator = dx1 * dy2 - dx2 * dy1
  let g = 0
  let h = 0
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    if (Math.abs(denominator) < 1e-9) return 'none'
    g = (dx3 * dy2 - dx2 * dy3) / denominator
    h = (dx1 * dy3 - dx3 * dy1) / denominator
  }
  const a = x1 - x0 + g * x1
  const b = x3 - x0 + h * x3
  const c = x0
  const d = y1 - y0 + g * y1
  const e = y3 - y0 + h * y3
  const f = y0
  // The element spans width×height, so its own coordinates scale the
  // unit-square homography's first two columns.
  const m = [
    a / width,
    d / width,
    0,
    g / width,
    b / height,
    e / height,
    0,
    h / height,
    0,
    0,
    1,
    0,
    c,
    f,
    0,
    1,
  ]
  return `matrix3d(${m.map((value) => value.toPrecision(10)).join(',')})`
}

/** Passing a reference page's texts onto the work page: how each block
 * passes, and which work block it lands on. The desktop matches again
 * when it passes, so this is the preview the choices are made against. */

export type TransferMode = 'editable' | 'pixels' | 'both' | 'skip'
export type ConflictChoice = 'keep_mine' | 'use_reference'

/** A reference block as reading it answered: bounds in reference pixels. */
export interface SourceBlock {
  key: string
  text: string
  source_text: string
  role: Role
  bounds: [number, number, number, number]
  background_drag: boolean
}

/** Balloons and captions pass as editable text; sound effects, signs,
 * and logos keep the reference's own lettering as pixels. */
export function defaultTransferMode(role: Role): TransferMode {
  return role === 'sfx' ? 'pixels' : 'editable'
}

/** Where a point of the reference page, in its fractions, lands on the
 * work page in its fractions, under the confirmed corners. */
export function mapReferencePoint(corners: Corners, point: [number, number]): [number, number] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners
  const dx1 = x1 - x2
  const dx2 = x3 - x2
  const dx3 = x0 - x1 + x2 - x3
  const dy1 = y1 - y2
  const dy2 = y3 - y2
  const dy3 = y0 - y1 + y2 - y3
  const denominator = dx1 * dy2 - dx2 * dy1
  let g = 0
  let h = 0
  if ((Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) && Math.abs(denominator) > 1e-9) {
    g = (dx3 * dy2 - dx2 * dy3) / denominator
    h = (dx1 * dy3 - dx3 * dy1) / denominator
  }
  const a = x1 - x0 + g * x1
  const b = x3 - x0 + h * x3
  const d = y1 - y0 + g * y1
  const e = y3 - y0 + h * y3
  const [u, v] = point
  const w = g * u + h * v + 1
  return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]
}

export type Box = [number, number, number, number]

/** A reference box as the box it lands in on the work page, in work pixels. */
export function mappedBounds(
  corners: Corners,
  bounds: Box,
  referenceSize: [number, number],
  workSize: [number, number],
): Box {
  const points = (
    [
      [bounds[0], bounds[1]],
      [bounds[0] + bounds[2], bounds[1]],
      [bounds[0] + bounds[2], bounds[1] + bounds[3]],
      [bounds[0], bounds[1] + bounds[3]],
    ] as [number, number][]
  ).map(([x, y]) => {
    const [u, v] = mapReferencePoint(corners, [x / referenceSize[0], y / referenceSize[1]])
    return [u * workSize[0], v * workSize[1]] as [number, number]
  })
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  return [x0, y0, Math.max(1, Math.max(...xs) - x0), Math.max(1, Math.max(...ys) - y0)]
}

/** Where a text sits on its page: its frame's box with its transform
 * applied, or a small box at a point text's origin. */
export function textBounds(text: Text | null | undefined): Box {
  const frame = text?.frame
  let box: Box = [0, 0, 1, 1]
  if (typeof frame === 'object' && frame.box) {
    const { x, y, width, height } = frame.box.bounds
    box = [x, y, width, height]
  } else if (typeof frame === 'object' && frame.path) {
    const numbers = (frame.path.path.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    const xs = numbers.filter((_, index) => index % 2 === 0)
    const ys = numbers.filter((_, index) => index % 2 === 1)
    if (xs.length && ys.length) {
      box = [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      ]
    }
  }
  const transform = text?.transform
  if (!transform?.length) return box
  const points = (
    [
      [box[0], box[1]],
      [box[0] + box[2], box[1]],
      [box[0] + box[2], box[1] + box[3]],
      [box[0], box[1] + box[3]],
    ] as [number, number][]
  ).map(([x, y]) => {
    const [[a, b, c], [d, e, f]] = transform
    const w = transform.length > 2 ? transform[2][0] * x + transform[2][1] * y + transform[2][2] : 1
    return [(a * x + b * y + c) / w, (d * x + e * y + f) / w] as [number, number]
  })
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  return [x0, y0, Math.max(1, Math.max(...xs) - x0), Math.max(1, Math.max(...ys) - y0)]
}

export interface TransferTarget {
  id: string
  bounds: Box
  locked: boolean
  translation: string
}

function iou(a: Box, b: Box): number {
  const shared =
    Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]))
  const whole = a[2] * a[3] + b[2] * b[3] - shared
  return whole <= 0 ? 0 : shared / whole
}

/** Each mapped reference box's work block, best overlap first; a centre
 * near enough matches where the editions lettered the same balloon
 * differently, and nothing near leaves the block to be created. */
export function matchTransfer(
  mapped: readonly Box[],
  targets: readonly TransferTarget[],
): (number | null)[] {
  const pairs: [number, number, number][] = []
  mapped.forEach((bounds, at) => {
    targets.forEach((target, held) => {
      const overlap = iou(bounds, target.bounds)
      const centre = Math.hypot(
        bounds[0] + bounds[2] / 2 - (target.bounds[0] + target.bounds[2] / 2),
        bounds[1] + bounds[3] / 2 - (target.bounds[1] + target.bounds[3] / 2),
      )
      if (overlap >= 0.03 || centre <= Math.max(bounds[2], bounds[3]) * 0.75) {
        pairs.push([overlap - centre / 100_000, at, held])
      }
    })
  })
  pairs.sort((a, b) => b[0] - a[0])
  const matched: (number | null)[] = mapped.map(() => null)
  const taken = targets.map(() => false)
  for (const [, at, held] of pairs) {
    if (matched[at] === null && !taken[held]) {
      matched[at] = held
      taken[held] = true
    }
  }
  return matched
}

/** Whether a work block already holds a different translation. */
export function transferConflict(mine: string, incoming: string): boolean {
  const held = (text: string) => text.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
  return held(mine) !== '' && held(mine) !== held(incoming)
}

/** Whether pixel patches will soften: the work page is over 1.5× the
 * reference's width. */
export function sharpnessWarning(workWidth: number, referenceWidth: number): boolean {
  return referenceWidth > 0 && workWidth > referenceWidth * 1.5
}

/** The batch over every paired page, in order: green passes, amber
 * only when included after review, red stays out until resolved, and
 * a page with no pair, no confirmed alignment, or a transfer already
 * passed is never touched by the batch. */
export type PassMode = 'texts' | 'color' | 'both'

export interface BatchCandidate {
  /** The work page's index in the project. */
  work: number
  /** The paired reference page's name, or null when it has none. */
  reference: string | null
  /** The confirmed alignment's confidence, or null when unaligned. */
  confidence: number | null
  /** That this pair's texts already passed, page by page or in a batch. */
  passed: boolean
  /** That this pair's colour already passed and shows. */
  colorPassed?: boolean
}

export type BatchState = ConfidenceLevel | 'unpaired' | 'unaligned' | 'passed'

export function batchState(candidate: BatchCandidate, mode: PassMode = 'texts'): BatchState {
  if (candidate.reference === null) return 'unpaired'
  const textsDone = mode === 'color' || candidate.passed
  const colorDone = mode === 'texts' || Boolean(candidate.colorPassed)
  if (textsDone && colorDone) return 'passed'
  if (candidate.confidence === null) return 'unaligned'
  return confidenceLevel(candidate.confidence)
}

export function batchSummary(
  candidates: readonly BatchCandidate[],
  mode: PassMode = 'texts',
): Record<BatchState, number> {
  const summary: Record<BatchState, number> = {
    green: 0,
    amber: 0,
    red: 0,
    unpaired: 0,
    unaligned: 0,
    passed: 0,
  }
  for (const candidate of candidates) summary[batchState(candidate, mode)] += 1
  return summary
}

/** The pages a batch passes, in project order: every green, plus the
 * amber ones only when they were included. */
export function batchReady(
  candidates: readonly BatchCandidate[],
  includeAmber: boolean,
  mode: PassMode = 'texts',
): BatchCandidate[] {
  return candidates.filter((candidate) => {
    const state = batchState(candidate, mode)
    return state === 'green' || (includeAmber && state === 'amber')
  })
}

/** A byte count as the panel shows sizes: whole KB under a MB, one
 * decimal above, so an estimate reads at a glance. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Whether a located edition is the linked one: the same pages, in
 * the same order, so the pairing and alignments still name the pages
 * they were made against. Its fingerprint may differ — a moved copy
 * keeps its pages but not its stamps. */
export function sameReferencePages(linked: readonly string[], located: readonly string[]): boolean {
  return linked.length === located.length && linked.every((page, at) => page === located[at])
}
