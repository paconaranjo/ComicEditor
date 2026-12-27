import { describe, expect, it } from 'vitest'

import { orderModels, parseFavorites, recommendedModels, toggleFavorite } from '@/lib/models'
import type { Model } from '@koharu/ipc/protocol'

const model = (reference: string, name = reference): Model => ({
  reference,
  name,
  vendor: reference.split('/')[0] ?? reference,
  images: false,
  tools: false,
})

const catalog = [
  model('koharu/hy-mt3-7b', 'Hy-MT3 7B'),
  model('koharu/index-translate-9b', 'Index-Translate 9B'),
  model('koharu/plamo-3-translate-8b', 'PLaMo 3 Translate 8B'),
  model('google/gemini-flash', 'Gemini Flash'),
  model('mistral/mistral-large', 'Mistral Large'),
  model('openrouter/qwen3-32b', 'Qwen3 32B'),
  model('openrouter/llama-70b', 'Llama 70B'),
  model('acme/mystery-1', 'Mystery 1'),
]

describe('model favorites', () => {
  it('reads only a stored list of references', () => {
    expect(parseFavorites(null)).toEqual([])
    expect(parseFavorites('not json')).toEqual([])
    expect(parseFavorites('{"a":1}')).toEqual([])
    expect(parseFavorites('["a/b", 3, "a/b", "c/d"]')).toEqual(['a/b', 'c/d'])
  })

  it('stars last and unstars in place', () => {
    expect(toggleFavorite(['a/b'], 'c/d')).toEqual(['a/b', 'c/d'])
    expect(toggleFavorite(['a/b', 'c/d'], 'a/b')).toEqual(['c/d'])
  })
})

describe('recommended models', () => {
  it('leads with the translation specialists for Spanish', () => {
    const names = recommendedModels(catalog, 'es').map(({ name }) => name)
    expect(names[0]).toBe('Hy-MT3 7B')
    expect(names).toContain('Gemini Flash')
    expect(names).not.toContain('Mystery 1')
  })

  it('lifts the family known for the language', () => {
    expect(recommendedModels(catalog, 'ja')[0]?.name).toBe('PLaMo 3 Translate 8B')
    const french = recommendedModels(catalog, 'fr').map(({ name }) => name)
    expect(french.indexOf('Mistral Large')).toBeLessThan(french.indexOf('Gemini Flash'))
  })

  it('caps a vendor so one catalog cannot fill the section', () => {
    const many = [
      model('openrouter/gemini-a', 'Gemini A'),
      model('openrouter/gemini-b', 'Gemini B'),
      model('openrouter/gemini-c', 'Gemini C'),
      model('google/gemini-flash', 'Gemini Flash'),
    ]
    const names = recommendedModels(many, 'es').map(({ name }) => name)
    expect(names.filter((name) => name.startsWith('Gemini '))).toHaveLength(3)
  })
})

describe('picker order', () => {
  it('puts favorites, then recommended, then the rest by vendor, each model once', () => {
    const ordered = orderModels(catalog, ['openrouter/llama-70b', 'gone/model'], 'es')
    expect(ordered[0]).toEqual({ model: catalog[6], section: 'favorites' })
    expect(ordered[1]?.section).toBe('recommended')
    expect(ordered.at(-1)).toEqual({ model: catalog[7], section: 'all' })
    expect(new Set(ordered.map(({ model }) => model.reference)).size).toBe(catalog.length)
    // A favorite is not repeated among the recommended.
    expect(ordered.filter(({ model }) => model.reference === 'openrouter/llama-70b')).toHaveLength(
      1,
    )
  })

  it('lists a repeated reference once, however often the catalog repeats it', () => {
    const repeated = [
      model('copilot/gpt-4o', 'GPT-4o'),
      model('copilot/gpt-4.1', 'GPT-4.1'),
      model('copilot/gpt-4o', 'GPT-4o'),
      model('copilot/gpt-4.1', 'GPT-4.1'),
      model('copilot/claude-sonnet', 'Claude Sonnet'),
    ]
    const ordered = orderModels(repeated, ['copilot/gpt-4o'], 'es')
    expect(ordered.map(({ model }) => model.reference)).toEqual([
      'copilot/gpt-4o',
      'copilot/claude-sonnet',
      'copilot/gpt-4.1',
    ])
    expect(new Set(ordered.map(({ model }) => model.reference)).size).toBe(ordered.length)
    expect(recommendedModels(repeated, 'es').map(({ reference }) => reference)).toEqual([
      'copilot/claude-sonnet',
      'copilot/gpt-4o',
    ])
  })

  it('has no recommended section without a target language', () => {
    const ordered = orderModels(catalog, [])
    expect(ordered.every(({ section }) => section === 'all')).toBe(true)
  })
})
