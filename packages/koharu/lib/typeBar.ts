/** The floating type bar's customizable tool group: three profiles, each
 * keeping its own tools in its own order. The reading order in
 * Settings → Stages picks the western or the oriental profile by default;
 * the specialized one is chosen by hand on the bar and never replaces that
 * default. A profile's tools are a view preference of this profile, never
 * part of the project, and changing profile changes no saved text.
 *
 * Only tools that already work are in the catalog; a dead button is
 * worse than a missing one. */
export type TypeBarTool =
  | 'case'
  | 'fit'
  | 'hyphenation'
  | 'blockType'
  | 'direction'
  | 'orientation'
  | 'ruby'
  | 'emphasis'
  | 'balloonVectors'
  | 'nodes'
  | 'fineRotation'
  | 'curvedText'
  | 'opacity'
  | 'contrast'

export type TypeBarProfile = 'western' | 'oriental' | 'specialized'

export const typeBarProfiles: TypeBarProfile[] = ['western', 'oriental', 'specialized']

/** The catalog, grouped by the profile each tool belongs to by default.
 * Customizing may mix groups freely; a tool appears at most once. */
export const typeBarCatalog: { profile: TypeBarProfile; tools: TypeBarTool[] }[] = [
  { profile: 'western', tools: ['case', 'fit', 'hyphenation', 'blockType'] },
  { profile: 'oriental', tools: ['direction', 'orientation', 'ruby', 'emphasis'] },
  {
    profile: 'specialized',
    tools: ['balloonVectors', 'nodes', 'fineRotation', 'curvedText', 'opacity', 'contrast'],
  },
]

export const typeBarTools: TypeBarTool[] = typeBarCatalog.flatMap((group) => group.tools)

/** Each profile's factory group, as the bar showed it before customizing:
 * western and oriental keep their four, specialized starts with its
 * six tools that already work. */
export const typeBarFactory: Record<TypeBarProfile, TypeBarTool[]> = {
  western: ['case', 'fit', 'hyphenation', 'blockType'],
  oriental: ['direction', 'orientation', 'ruby', 'emphasis'],
  specialized: ['balloonVectors', 'nodes', 'fineRotation', 'curvedText', 'opacity', 'contrast'],
}

export type TypeBarGroups = Record<TypeBarProfile, TypeBarTool[]>

/** How many tools the bar shows before the rest gather under its overflow
 * button, as the approved mockup sets it. */
export const TYPE_BAR_VISIBLE = 6

/** The saved groups as the catalog now knows them: unknown or repeated
 * tools dropped, a profile never saved at its factory group. An empty
 * group stays empty; it is a choice, not a missing value. */
export function sanitizeTypeBarGroups(
  saved: Partial<Record<TypeBarProfile, string[]>> | null | undefined,
): TypeBarGroups {
  const groups = {} as TypeBarGroups
  for (const profile of typeBarProfiles) {
    const tools = saved?.[profile]
    // A specialized group saved before the vector tools, fine rotation or
    // curved text existed, still at an old factory group, takes the new one;
    // a group the user actually customized stands as saved.
    const grown =
      profile === 'specialized' &&
      ((tools?.length === 2 && tools[0] === 'opacity' && tools[1] === 'contrast') ||
        (tools?.length === 4 &&
          tools[0] === 'balloonVectors' &&
          tools[1] === 'nodes' &&
          tools[2] === 'opacity' &&
          tools[3] === 'contrast') ||
        (tools?.length === 5 &&
          tools[0] === 'balloonVectors' &&
          tools[1] === 'nodes' &&
          tools[2] === 'fineRotation' &&
          tools[3] === 'opacity' &&
          tools[4] === 'contrast'))
    groups[profile] = grown
      ? [...typeBarFactory[profile]]
      : tools === undefined
        ? [...typeBarFactory[profile]]
        : [...new Set(tools)].filter((tool): tool is TypeBarTool =>
            typeBarTools.includes(tool as TypeBarTool),
          )
  }
  return groups
}

/** Adds `tool` at the end of `profile`'s group, unless it is already there. */
export function addTypeBarTool(
  groups: TypeBarGroups,
  profile: TypeBarProfile,
  tool: TypeBarTool,
): TypeBarGroups {
  if (groups[profile].includes(tool)) return groups
  return { ...groups, [profile]: [...groups[profile], tool] }
}

/** Takes `tool` out of `profile`'s group; the group may end up empty. */
export function removeTypeBarTool(
  groups: TypeBarGroups,
  profile: TypeBarProfile,
  tool: TypeBarTool,
): TypeBarGroups {
  return { ...groups, [profile]: groups[profile].filter((candidate) => candidate !== tool) }
}

/** Moves the tool at `from` to `to` within `profile`'s group, clamped to
 * the group; the other profiles keep their order. */
export function moveTypeBarTool(
  groups: TypeBarGroups,
  profile: TypeBarProfile,
  from: number,
  to: number,
): TypeBarGroups {
  const tools = [...groups[profile]]
  if (from < 0 || from >= tools.length) return groups
  const [tool] = tools.splice(from, 1)
  tools.splice(Math.max(0, Math.min(to, tools.length)), 0, tool)
  return { ...groups, [profile]: tools }
}

/** Returns `profile` to its factory group, leaving the others as they are. */
export function resetTypeBarProfile(groups: TypeBarGroups, profile: TypeBarProfile): TypeBarGroups {
  return { ...groups, [profile]: [...typeBarFactory[profile]] }
}
