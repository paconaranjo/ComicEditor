'use client'

import { commands } from '@koharu/ipc/protocol'

import { registerDictionary, type SpellLanguage } from './search'

/** The full Hunspell dictionaries, loaded the first time spelling is
 * used: the desktop command downloads each language's dictionary at a
 * pinned commit, verifies it, and keeps it for later starts, so this
 * only asks once per language per start. A dictionary that cannot be
 * fetched leaves the core vocabulary in place; spelling still works,
 * with fewer known words, and the next start tries again. */

const loading = new Map<SpellLanguage, Promise<boolean>>()

/** Whether `language`'s full dictionary is registered now, loading it
 * first when this start has not asked yet. */
export function loadDictionary(language: SpellLanguage): Promise<boolean> {
  let held = loading.get(language)
  if (!held) {
    held = commands
      .getDictionary(language)
      .then(({ dic, aff }) => {
        registerDictionary(language, dic, aff)
        return true
      })
      .catch(() => false)
    loading.set(language, held)
  }
  return held
}

/** Every spelling language's dictionary, for the OCR review, which does
 * not know which language the recognizer read. Answers whether any of
 * them registered, so the review can read its words again. */
export async function loadDictionaries(): Promise<boolean> {
  const loaded = await Promise.all((['en', 'es', 'fr'] as const).map(loadDictionary))
  return loaded.some(Boolean)
}
