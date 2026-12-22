import type { BlockStatus, ReviewIssue } from '@/lib/document'

/** A hideable interface label (chip or badge), by stable id. Hiding one only
 * stops it being drawn: the state, filter, search and data behind it keep
 * working, and nothing critical (stage errors, sync conflicts) is a label. */
export type LabelId = `status.${BlockStatus}` | 'numbering' | 'kind' | `issue.${ReviewIssue}`

export type LabelGroup = 'status' | 'numbering' | 'kind' | 'warnings'

export type LabelNameKey =
  | `story.status.${BlockStatus}`
  | 'settings.appearance.labels.numbering'
  | 'settings.appearance.labels.kind'
  | `story.review.issue.${ReviewIssue}`

export interface LabelDef {
  id: LabelId
  group: LabelGroup
  /** The locale key naming the label itself, where one already exists. */
  nameKey: LabelNameKey
}

const statuses: BlockStatus[] = [
  'pending',
  'untranslated',
  'doubtful',
  'translated',
  'approved',
  'protected',
]

const issues: ReviewIssue[] = ['sameAsSource', 'glossary', 'inconsistent']

export const labelDefs: LabelDef[] = [
  ...statuses.map((status): LabelDef => ({
    id: `status.${status}`,
    group: 'status',
    nameKey: `story.status.${status}`,
  })),
  { id: 'numbering', group: 'numbering', nameKey: 'settings.appearance.labels.numbering' },
  { id: 'kind', group: 'kind', nameKey: 'settings.appearance.labels.kind' },
  ...issues.map((issue): LabelDef => ({
    id: `issue.${issue}`,
    group: 'warnings',
    nameKey: `story.review.issue.${issue}`,
  })),
]

export const labelGroups: LabelGroup[] = ['status', 'numbering', 'kind', 'warnings']

/** The hidden set with `id` toggled, keeping only ids the registry knows, so a
 * stale saved id never hides a label that no longer exists. */
export function toggleLabel(hidden: readonly string[], id: LabelId): LabelId[] {
  const known = new Set(labelDefs.map((def) => def.id))
  const kept = hidden.filter((held): held is LabelId => known.has(held as LabelId))
  return kept.includes(id) ? kept.filter((held) => held !== id) : [...kept, id]
}
