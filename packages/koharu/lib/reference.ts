/** Pairing the project's pages with a linked reference edition's, by
 * order: work page `i` pairs with reference page `i + offset`, so a
 * reference with an extra cover pairs at offset 1 and one missing its
 * cover at -1. A work page whose pair falls outside the reference is
 * left unpaired, never forced. */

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
