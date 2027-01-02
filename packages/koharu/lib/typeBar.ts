/** The floating type bar's customizable tool group: three factory
 * profiles, each keeping its own tools in its own order, plus any
 * profiles the user creates, which copy an existing one and are then
 * their own. The reading order in Settings → Stages picks the western or
 * the oriental profile by default; the specialized one is chosen by hand
 * on the bar and never replaces that default. A profile's tools are a
 * view preference of this profile, never part of the project, and
 * changing profile changes no saved text.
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

/** The tools of one saved group as the catalog now knows them: unknown or
 * repeated tools dropped. An empty group stays empty; it is a choice, not
 * a missing value. */
function sanitizeTypeBarTools(saved: unknown): TypeBarTool[] {
  if (!Array.isArray(saved)) return []
  return [...new Set(saved)].filter((tool): tool is TypeBarTool =>
    typeBarTools.includes(tool as TypeBarTool),
  )
}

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
        : sanitizeTypeBarTools(tools)
  }
  return groups
}

/** A profile the user created: its own name and its own tools, kept beside
 * the three factory profiles. Factory profiles are reset, never renamed
 * or deleted; a custom one can be renamed and deleted. */
export interface TypeBarCustomProfile {
  id: string
  name: string
  tools: TypeBarTool[]
}

export type TypeBarCustomProfiles = TypeBarCustomProfile[]

/** Whether `id` names one of the three factory profiles. */
export function isTypeBarFactoryProfile(id: string): id is TypeBarProfile {
  return (typeBarProfiles as string[]).includes(id)
}

/** The saved custom profiles as they now stand: an entry needs an id no
 * factory profile or earlier entry uses and a name that is not blank;
 * its tools are sanitized like a factory group's. */
export function sanitizeTypeBarCustomProfiles(saved: unknown): TypeBarCustomProfiles {
  if (!Array.isArray(saved)) return []
  const seen = new Set<string>()
  const profiles: TypeBarCustomProfiles = []
  for (const entry of saved) {
    if (!entry || typeof entry !== 'object') continue
    const { id, name, tools } = entry as { id?: unknown; name?: unknown; tools?: unknown }
    if (typeof id !== 'string' || id === '' || isTypeBarFactoryProfile(id) || seen.has(id)) continue
    if (typeof name !== 'string' || name.trim() === '') continue
    seen.add(id)
    profiles.push({ id, name: name.trim().slice(0, 60), tools: sanitizeTypeBarTools(tools) })
  }
  return profiles
}

/** A fresh id for a custom profile, never a factory profile's name. */
export function newTypeBarCustomProfileId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `custom-${random}`
}

/** The profile a saved choice names: the choice itself when it is a
 * factory profile or a custom profile that still exists, the reading
 * order's default otherwise (a deleted custom profile hands back). */
export function resolveTypeBarProfile(
  chosen: string | null | undefined,
  customProfiles: TypeBarCustomProfiles,
  fallback: TypeBarProfile,
): string {
  if (chosen == null) return fallback
  if (isTypeBarFactoryProfile(chosen)) return chosen
  return customProfiles.some((profile) => profile.id === chosen) ? chosen : fallback
}

/** The tools of the profile `id` names, factory or custom; an unknown id
 * keeps no tools. */
export function typeBarToolsFor(
  groups: TypeBarGroups,
  customProfiles: TypeBarCustomProfiles,
  id: string,
): TypeBarTool[] {
  if (isTypeBarFactoryProfile(id)) return groups[id]
  return customProfiles.find((profile) => profile.id === id)?.tools ?? []
}

/** Sets the tools of one custom profile, leaving the others as they are. */
export function setTypeBarCustomProfileTools(
  profiles: TypeBarCustomProfiles,
  id: string,
  tools: TypeBarTool[],
): TypeBarCustomProfiles {
  return profiles.map((profile) =>
    profile.id === id ? { ...profile, tools: sanitizeTypeBarTools(tools) } : profile,
  )
}

/** Renames one custom profile; a blank name changes nothing. */
export function renameTypeBarCustomProfile(
  profiles: TypeBarCustomProfiles,
  id: string,
  name: string,
): TypeBarCustomProfiles {
  const trimmed = name.trim().slice(0, 60)
  if (trimmed === '') return profiles
  return profiles.map((profile) => (profile.id === id ? { ...profile, name: trimmed } : profile))
}

/** Takes one custom profile out; the factory profiles are not in this
 * list and cannot be deleted. */
export function removeTypeBarCustomProfile(
  profiles: TypeBarCustomProfiles,
  id: string,
): TypeBarCustomProfiles {
  return profiles.filter((profile) => profile.id !== id)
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

/** Moves the tool at `from` to `to` within one list of tools, clamped to
 * the list. */
export function moveToolInList(tools: TypeBarTool[], from: number, to: number): TypeBarTool[] {
  const moved = [...tools]
  if (from < 0 || from >= moved.length) return tools
  const [tool] = moved.splice(from, 1)
  moved.splice(Math.max(0, Math.min(to, moved.length)), 0, tool)
  return moved
}

/** Moves the tool at `from` to `to` within `profile`'s group, clamped to
 * the group; the other profiles keep their order. */
export function moveTypeBarTool(
  groups: TypeBarGroups,
  profile: TypeBarProfile,
  from: number,
  to: number,
): TypeBarGroups {
  return { ...groups, [profile]: moveToolInList(groups[profile], from, to) }
}

/** Returns `profile` to its factory group, leaving the others as they are. */
export function resetTypeBarProfile(groups: TypeBarGroups, profile: TypeBarProfile): TypeBarGroups {
  return { ...groups, [profile]: [...typeBarFactory[profile]] }
}
