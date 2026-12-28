export type ReaderDirection = 'rtl' | 'ltr'
export type ReaderPages = 'one' | 'double' | 'auto'

/** The direction pages turn: the chapter's own first, then the viewer's saved choice, then
 * Ajustes → Etapas' reading order, which defaults to western. A vertical strip turns forward
 * downward and to the right. */
export function readerDirection(
  chapter: string | null | undefined,
  chosen: ReaderDirection | null,
  readingOrder: string | null | undefined,
): ReaderDirection {
  if (chapter === 'vertical') return 'ltr'
  if (chapter === 'rtl' || chapter === 'ltr') return chapter
  if (chosen) return chosen
  return readingOrder === 'manga' ? 'rtl' : 'ltr'
}

/** One wheel or trackpad gesture as a page turn. Two fingers down on a trackpad with natural
 * scrolling arrives as a negative deltaY and advances a western comic, as the right arrow does;
 * manga turns the other way. */
export function wheelTurn(deltaY: number, direction: ReaderDirection): number {
  const down = deltaY < 0
  return direction === 'ltr' ? (down ? 1 : -1) : down ? -1 : 1
}

/** Whether two pages show side by side: a manual choice stands whatever the window's shape,
 * while Automática follows its orientation and keeps a vertical strip to one page. */
export function spreadingPages(pages: ReaderPages, wide: boolean, strip: boolean): boolean {
  if (pages === 'double') return true
  if (pages === 'one') return false
  return wide && !strip
}
