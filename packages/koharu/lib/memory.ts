import type { MemoryEntry } from '@koharu/ipc/protocol'

/** A memory row as the editor holds it. */
export interface MemoryRow {
  source: string
  target: string
}

/** A source as entries are told apart: case folded, whitespace collapsed,
 * as the translator compares a repeat. */
function key(source: string): string {
  return source.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

export function memoryRows(entries: MemoryEntry[] | undefined): MemoryRow[] {
  return (entries ?? []).map((entry) => ({ source: entry.source, target: entry.target }))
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
    bySource.delete(key(source))
    bySource.set(key(source), { source, target })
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
