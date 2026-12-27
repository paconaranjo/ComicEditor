import type { LayerId, MemoryEntry } from '@koharu/ipc/protocol'

/** A memory row as the editor holds it. */
export interface MemoryRow {
  source: string
  target: string
  /** The language `target` is in; absent in entries saved before it was recorded. */
  language?: string
}

/** A source as entries are told apart, as the translator compares a
 * repeat: case folded, whitespace collapsed, and the punctuation a
 * balloon's lettering varies dropped from the ends — except ¿?¡!, kept
 * exactly, so saving "WAIT  for me..." over "Wait for me" replaces its
 * entry instead of duplicating it, while "Wait!" and "Wait?" stay
 * different lines. */
function key(source: string): string {
  const folded = source.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
  const stripped = folded.replace(/^[^\p{L}\p{N}¿?¡!]+|[^\p{L}\p{N}¿?¡!]+$/gu, '')
  // A source of punctuation alone keeps its own key, rather than every
  // such line collapsing into one entry.
  return stripped || folded
}

export function memoryRows(entries: MemoryEntry[] | undefined): MemoryRow[] {
  return (entries ?? []).map((entry) => ({
    source: entry.source,
    target: entry.target,
    language: entry.language,
  }))
}

/** The rows worth saving: a source and its translation, one entry per
 * source, later rows replacing earlier ones and moving last, as a fresh
 * translation of the same line would. */
export function cleanMemory(rows: MemoryRow[]): MemoryEntry[] {
  const bySource = new Map<string, MemoryEntry>()
  for (const row of rows) {
    const source = row.source.trim()
    const target = row.target.trim()
    if (!source || !target) continue
    const held = `${key(source)}\u0000${row.language ?? ''}`
    bySource.delete(held)
    bySource.set(held, { source, target, language: row.language })
  }
  return [...bySource.values()]
}

/** A memory from a file's text: the JSON this app exports, or one entry a
 * line as `source<TAB>target` or `source => target`. Lines that say
 * nothing are left out; text that parses as neither gives no entries. */
export function parseMemory(text: string): MemoryEntry[] {
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return cleanMemory(
          parsed.flatMap((item) =>
            item && typeof item === 'object' && 'source' in item
              ? [
                  {
                    source: String((item as MemoryEntry).source ?? ''),
                    target: String((item as MemoryEntry).target ?? ''),
                    language:
                      typeof (item as MemoryEntry).language === 'string'
                        ? (item as MemoryEntry).language
                        : undefined,
                  },
                ]
              : [],
          ),
        )
      }
    } catch {
      return []
    }
    return []
  }
  return cleanMemory(
    trimmed.split(/\r?\n/).map((line) => {
      const [source, ...rest] = line.trim().split(/\t|=>/)
      return { source: source ?? '', target: rest.join('=>') }
    }),
  )
}

/** The memory as the JSON file an import reads back. */
export function memoryJson(entries: MemoryEntry[]): string {
  return `${JSON.stringify(entries, null, 2)}\n`
}

/** Imported entries over the ones held: an imported source replaces the
 * entry it matches, told apart as `key` tells them, instead of sitting
 * beside it as a second entry for the same line. */
export function mergeMemory(held: MemoryRow[], imported: MemoryEntry[]): MemoryEntry[] {
  return cleanMemory([...held, ...imported])
}

/** A block an import can rewrite: its layer, what it holds, and whether
 * it is locked (protected) where it sits. */
export interface MemoryBlock {
  layer: LayerId
  source: string
  translation: string
  locked: boolean
}

/** The balloons an import rewrites: every unlocked block whose source an
 * imported entry matches and whose translation is not already that
 * entry's, so a translation corrected outside the app lands in the
 * balloons it came from. */
export function memoryEdits(
  imported: MemoryEntry[],
  blocks: MemoryBlock[],
): { layer: LayerId; text: string }[] {
  const bySource = new Map(imported.map((entry) => [key(entry.source), entry.target]))
  return blocks.flatMap((block) => {
    const target = bySource.get(key(block.source))
    return !block.locked && target !== undefined && target !== block.translation
      ? [{ layer: block.layer, text: target }]
      : []
  })
}

/** One balloon of a transcribed volume: where it sits, what OCR read, and
 * the text as reviewed. The number is page-panel-balloon-text, as the
 * Script panel shows it with the page in front, so an outside correction
 * can name the exact balloon. */
export interface TranscriptEntry {
  num: string
  source: string
  target: string
}

/** A volume's transcript as JSON: every balloon in reading order, repeated
 * lines kept once per balloon (unlike the memory, which deduplicates by
 * source), so a glossary can be built from the whole volume and the file
 * imports back through the memory import. */
export function transcriptJson(entries: TranscriptEntry[]): string {
  return `${JSON.stringify(entries, null, 2)}\n`
}
