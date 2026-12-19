'use client'

import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type { FontFamily } from '@koharu/ipc/protocol'

/** Where a family comes from: installed in the system, bundled in the app's catalog, or
 * imported by the user into the app's fonts folder, which is the only kind that can be
 * deleted from the fonts preferences. */
export type FontSource = 'system' | 'catalog' | 'imported'

/** A family as `listFonts` answers it. `source` and `file` are optional here so the
 * interface also reads a list from a desktop that predates them, which then counts every
 * family as a system one with no file to delete. */
export type ManagedFontFamily = Omit<FontFamily, 'source' | 'file'> & {
  source?: string
  /** The imported file's name inside the fonts folder, what `deleteFont` takes. */
  file?: string | null
}

export function fontSource(family: ManagedFontFamily): FontSource {
  return family.source === 'catalog' || family.source === 'imported' ? family.source : 'system'
}

/** A family's name as favorites and hidden fonts keep it, so case, spacing and Unicode
 * composition don't make two entries of one family. */
export function normalizeFontName(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The families starred as favorites, by normalized name, and whether the picker lists only
 * them, as Photoshop's font menu keeps favorites and its Show Favorite Fonts filter. Every
 * picker and the fonts preferences share them, and the interface keeps them in its browser
 * profile, as it does the editor's panel widths. */
export const useFavoriteFonts = create<{
  favorites: string[]
  only: boolean
  toggle: (family: string) => void
  showOnly: (only: boolean) => void
}>()(
  persist(
    (set) => ({
      favorites: [],
      only: false,
      toggle: (family) =>
        set(({ favorites }) => {
          const name = normalizeFontName(family)
          return {
            favorites: favorites.includes(name)
              ? favorites.filter((favorite) => favorite !== name)
              : [...favorites, name],
          }
        }),
      showOnly: (only) => set({ only }),
    }),
    { name: 'favorite-fonts' },
  ),
)

/** The families hidden from the font pickers, by normalized name, kept in the interface's
 * browser profile as a plain list under this key. Hiding never uninstalls or deletes a
 * family; the fonts preferences show it again. */
const hiddenFontsKey = 'hidden-fonts'

const noHiddenFonts: string[] = []
let hiddenCache: string[] | null = null
const hiddenListeners = new Set<() => void>()

function readHiddenFonts(): string[] {
  if (hiddenCache) return hiddenCache
  let hidden: string[] = []
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(hiddenFontsKey) ?? '[]')
    if (Array.isArray(stored)) {
      hidden = [
        ...new Set(stored.filter((name) => typeof name === 'string').map(normalizeFontName)),
      ]
    }
  } catch {
    // A list that can't be read hides nothing, rather than breaking every picker.
  }
  hiddenCache = hidden
  return hidden
}

function writeHiddenFonts(hidden: string[]): void {
  hiddenCache = hidden
  try {
    localStorage.setItem(hiddenFontsKey, JSON.stringify(hidden))
  } catch {
    // Storage full or refused: the choice still holds for this session.
  }
  for (const listener of hiddenListeners) listener()
}

function subscribeHiddenFonts(listener: () => void): () => void {
  hiddenListeners.add(listener)
  // Another window of the interface hiding a family reaches this one the same way.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== hiddenFontsKey) return
    hiddenCache = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    hiddenListeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** The hidden families and the eye that hides or shows one, shared by the fonts
 * preferences and every picker. */
export function useHiddenFonts() {
  const hidden = useSyncExternalStore(subscribeHiddenFonts, readHiddenFonts, () => noHiddenFonts)
  return {
    hidden,
    isHidden: (family: string) => hidden.includes(normalizeFontName(family)),
    toggleHidden: (family: string) => {
      const name = normalizeFontName(family)
      const current = readHiddenFonts()
      writeHiddenFonts(
        current.includes(name)
          ? current.filter((hiddenName) => hiddenName !== name)
          : [...current, name],
      )
    },
  }
}

/** The families a picker lists: the hidden ones left out, except the one already chosen,
 * so a text set in a hidden family still shows its name and can keep it. */
export function visibleFontFamilies(
  families: FontFamily[],
  hidden: string[],
  selected?: string,
): FontFamily[] {
  if (hidden.length === 0) return families
  const chosen = selected ? normalizeFontName(selected) : null
  return families.filter((family) => {
    const name = normalizeFontName(family.name)
    return name === chosen || !hidden.includes(name)
  })
}
