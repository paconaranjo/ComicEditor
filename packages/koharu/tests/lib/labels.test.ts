import { describe, expect, it } from 'vitest'

import { labelDefs, toggleLabel } from '@/lib/labels'

describe('hideable labels', () => {
  it('registers each label once', () => {
    const ids = labelDefs.map((def) => def.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('toggles a label and drops stale saved ids', () => {
    expect(toggleLabel([], 'status.approved')).toEqual(['status.approved'])
    expect(toggleLabel(['status.approved'], 'status.approved')).toEqual([])
    expect(toggleLabel(['status.gone', 'numbering'], 'kind')).toEqual(['numbering', 'kind'])
  })
})
