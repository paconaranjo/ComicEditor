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
