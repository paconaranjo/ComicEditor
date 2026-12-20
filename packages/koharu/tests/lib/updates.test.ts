import { describe, expect, it } from 'vitest'

import { compareVersions, newerRelease } from '@/lib/updates'

describe('updates', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBeGreaterThan(0)
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('0.1.9', '0.1.10')).toBeLessThan(0)
  })

  it('picks the newest version release and ignores nightlies and drafts', () => {
    const release = newerRelease(
      [
        { tag_name: 'nightly-2026-12-19-85141c7', html_url: 'https://example.test/nightly' },
        { tag_name: 'v0.3.0', draft: true },
        { tag_name: 'v0.1.0' },
        { tag_name: 'v0.2.0', html_url: 'https://example.test/v0.2.0', body: ' Notas ' },
      ],
      '0.1.0',
    )
    expect(release).toEqual({
      version: '0.2.0',
      url: 'https://example.test/v0.2.0',
      notes: 'Notas',
    })
  })

  it('answers null when up to date', () => {
    expect(newerRelease([{ tag_name: 'v0.1.0' }], '0.1.0')).toBeNull()
  })
})
