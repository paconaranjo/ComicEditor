import { describe, expect, it } from 'vitest'

import {
  addTypeBarTool,
  moveTypeBarTool,
  removeTypeBarCustomProfile,
  removeTypeBarTool,
  renameTypeBarCustomProfile,
  resetTypeBarProfile,
  resolveTypeBarProfile,
  sanitizeTypeBarCustomProfiles,
  sanitizeTypeBarGroups,
  setTypeBarCustomProfileTools,
  typeBarCatalog,
  typeBarFactory,
  typeBarTools,
  typeBarToolsFor,
} from '@/lib/typeBar'

describe('type bar profiles', () => {
  it('registers each catalog tool once, in its factory profile', () => {
    expect(new Set(typeBarTools).size).toBe(typeBarTools.length)
    for (const { profile, tools } of typeBarCatalog) {
      expect(typeBarFactory[profile]).toEqual(tools)
    }
  })

  it('keeps an empty group empty and drops unknown or repeated saved tools', () => {
    const groups = sanitizeTypeBarGroups({
      western: [],
      oriental: ['ruby', 'gone', 'ruby', 'case'],
    })
    expect(groups.western).toEqual([])
    expect(groups.oriental).toEqual(['ruby', 'case'])
    expect(groups.specialized).toEqual(typeBarFactory.specialized)
  })

  it('grows a specialized group saved at the old factory pair, keeping a customized one', () => {
    expect(sanitizeTypeBarGroups({ specialized: ['opacity', 'contrast'] }).specialized).toEqual(
      typeBarFactory.specialized,
    )
    expect(sanitizeTypeBarGroups({ specialized: ['contrast'] }).specialized).toEqual(['contrast'])
    expect(typeBarFactory.specialized).toContain('balloonVectors')
    expect(typeBarFactory.specialized).toContain('nodes')
    expect(typeBarFactory.specialized).toContain('fineRotation')
    expect(typeBarFactory.specialized).toContain('curvedText')
    expect(
      sanitizeTypeBarGroups({ specialized: ['balloonVectors', 'nodes', 'opacity', 'contrast'] })
        .specialized,
    ).toEqual(typeBarFactory.specialized)
    expect(
      sanitizeTypeBarGroups({
        specialized: ['balloonVectors', 'nodes', 'fineRotation', 'opacity', 'contrast'],
      }).specialized,
    ).toEqual(typeBarFactory.specialized)
  })

  it('sanitizes custom profiles and resolves a chosen one', () => {
    const custom = sanitizeTypeBarCustomProfiles([
      { id: 'custom-1', name: ' Mine ', tools: ['ruby', 'gone', 'ruby'] },
      { id: 'western', name: 'Impostor', tools: [] },
      { id: 'custom-1', name: 'Again', tools: [] },
      { id: 'custom-2', name: '  ', tools: [] },
      'junk',
    ])
    expect(custom).toEqual([{ id: 'custom-1', name: 'Mine', tools: ['ruby'] }])
    expect(sanitizeTypeBarCustomProfiles(null)).toEqual([])

    const groups = sanitizeTypeBarGroups(null)
    expect(resolveTypeBarProfile(null, custom, 'western')).toBe('western')
    expect(resolveTypeBarProfile('oriental', custom, 'western')).toBe('oriental')
    expect(resolveTypeBarProfile('custom-1', custom, 'western')).toBe('custom-1')
    expect(resolveTypeBarProfile('custom-gone', custom, 'oriental')).toBe('oriental')
    expect(typeBarToolsFor(groups, custom, 'western')).toEqual(groups.western)
    expect(typeBarToolsFor(groups, custom, 'custom-1')).toEqual(['ruby'])
    expect(typeBarToolsFor(groups, custom, 'custom-gone')).toEqual([])

    const renamed = renameTypeBarCustomProfile(custom, 'custom-1', 'Yours')
    expect(renamed[0].name).toBe('Yours')
    expect(renameTypeBarCustomProfile(custom, 'custom-1', ' ')).toBe(custom)
    const retooled = setTypeBarCustomProfileTools(renamed, 'custom-1', ['case', 'case'])
    expect(retooled[0].tools).toEqual(['case'])
    expect(removeTypeBarCustomProfile(retooled, 'custom-1')).toEqual([])
  })

  it('mixes profiles without duplicating, reorders and resets one profile', () => {
    let groups = sanitizeTypeBarGroups(null)
    groups = addTypeBarTool(groups, 'western', 'ruby')
    groups = addTypeBarTool(groups, 'western', 'ruby')
    expect(groups.western).toEqual([...typeBarFactory.western, 'ruby'])
    groups = moveTypeBarTool(groups, 'western', 4, 0)
    expect(groups.western[0]).toBe('ruby')
    groups = removeTypeBarTool(groups, 'western', 'ruby')
    expect(groups.western).toEqual(typeBarFactory.western)
    groups = resetTypeBarProfile({ ...groups, oriental: [], western: ['opacity'] }, 'oriental')
    expect(groups.oriental).toEqual(typeBarFactory.oriental)
    expect(groups.western).toEqual(['opacity'])
  })
})
