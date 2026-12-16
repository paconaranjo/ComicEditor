import type { GlossaryTerm } from '@koharu/ipc/protocol'

/** A glossary row as the editor holds it, every field present. */
export interface GlossaryRow {
  source: string
  target: string
  protected: boolean
}

export function glossaryRows(terms: GlossaryTerm[] | undefined): GlossaryRow[] {
  return (terms ?? []).map((term) => ({
    source: term.source,
    target: term.target ?? '',
    protected: term.protected ?? false,
  }))
}

/** The rows worth saving: a source, and a target unless protected. Later rows
 * for the same source replace earlier ones, as an import over an edit would. */
export function cleanGlossary(rows: GlossaryRow[]): GlossaryTerm[] {
  const bySource = new Map<string, GlossaryTerm>()
  for (const row of rows) {
    const source = row.source.trim()
    const target = row.target.trim()
    if (!source || (!row.protected && !target)) continue
    bySource.set(source.toLocaleLowerCase(), {
      source,
      ...(row.protected ? { protected: true } : { target }),
    })
  }
  return [...bySource.values()]
}

/** A glossary from a file's text: the JSON this app exports, or one term a
 * line as `source<TAB>target`, `source => target`, or `!source` for a
 * protected term kept exactly as written. Lines that say nothing are left
 * out; text that parses as neither gives no terms. */
export function parseGlossary(text: string): GlossaryTerm[] {
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return cleanGlossary(
          parsed.flatMap((item) =>
            item && typeof item === 'object' && 'source' in item
              ? [
                  {
                    source: String((item as GlossaryTerm).source ?? ''),
                    target: String((item as GlossaryTerm).target ?? ''),
                    protected: Boolean((item as GlossaryTerm).protected),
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
  return cleanGlossary(
    trimmed.split(/\r?\n/).map((line) => {
      const row = line.trim()
      if (row.startsWith('!')) return { source: row.slice(1), target: '', protected: true }
      const [source, ...rest] = row.split(/\t|=>/)
      return { source: source ?? '', target: rest.join('=>'), protected: false }
    }),
  )
}

/** The glossary as the JSON file an import reads back. */
export function glossaryJson(terms: GlossaryTerm[]): string {
  return `${JSON.stringify(terms, null, 2)}\n`
}
