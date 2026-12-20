import type { CustomRestoreModel, RestorePreset, RestorerConfig } from '@koharu/ipc/protocol'

/** A restoration model as the interface names it, with the licence its
 * weights carry, shown before any download. */
export interface RestoreModelInfo {
  id: string
  name: string
  scale: number
  license: string
  /** Non-commercial weights: the label must say so before a download. */
  nonCommercial: boolean
}

export const restoreModels: RestoreModelInfo[] = [
  { id: '1x-dejpg', name: '1xDeJPG', scale: 1, license: 'CC BY 4.0', nonCommercial: false },
  {
    id: '1x-dehalftone',
    name: '1x Dehalftone (Bendel)',
    scale: 1,
    license: 'CC BY 4.0',
    nonCommercial: false,
  },
  {
    id: '2x-animesharp',
    name: '2x AnimeSharpV3',
    scale: 2,
    license: 'CC BY-NC-SA 4.0',
    nonCommercial: true,
  },
  {
    id: '4x-ultrasharp',
    name: '4x UltraSharp',
    scale: 4,
    license: 'CC BY-NC-SA 4.0',
    nonCommercial: true,
  },
  {
    id: '2x-mangajanai-auto',
    name: '2x MangaJaNai automático (B/N)',
    scale: 2,
    license: 'CC BY-NC 4.0',
    nonCommercial: true,
  },
  {
    id: '2x-illustrationjanai-v3detail',
    name: '2x IllustrationJaNai V3detail',
    scale: 2,
    license: 'CC BY-NC 4.0',
    nonCommercial: true,
  },
  {
    id: '2x-illustrationjanai-v3denoise',
    name: '2x IllustrationJaNai V3denoise',
    scale: 2,
    license: 'CC BY-NC 4.0',
    nonCommercial: true,
  },
  {
    id: '4x-illustrationjanai-v1',
    name: '4x IllustrationJaNai V1',
    scale: 4,
    license: 'CC BY-NC 4.0',
    nonCommercial: true,
  },
]

export const restorePresets: RestorePreset[] = [
  'clean',
  'clean-scale-comic',
  'scale-photo',
  'custom',
]

const presetChains: Record<Exclude<RestorePreset, 'custom'>, string[]> = {
  clean: ['1x-dejpg'],
  'clean-scale-comic': ['1x-dejpg', '2x-animesharp'],
  'scale-photo': ['4x-ultrasharp'],
}

/** The chain a config runs, in order: the preset's, or the hand-built one. */
export function restoreChain(config: RestorerConfig): string[] {
  const preset = config.preset ?? 'clean-scale-comic'
  return preset === 'custom' ? (config.models ?? []) : presetChains[preset]
}

/** The config with its chain replaced, which makes it custom. */
export function withChain(config: RestorerConfig, models: string[]): RestorerConfig {
  return { ...config, preset: 'custom', models }
}

/** The user's own models as the interface names them, grouped by scale. */
export function customRestoreModels(config: RestorerConfig): RestoreModelInfo[] {
  return [...(config.custom_models ?? [])]
    .sort((a, b) => a.scale - b.scale || a.name.localeCompare(b.name))
    .map((model) => ({
      id: model.id,
      name: model.name,
      scale: model.scale,
      license: 'propio',
      nonCommercial: false,
    }))
}

export function restoreModelInfo(id: string, config?: RestorerConfig): RestoreModelInfo {
  return (
    restoreModels.find((model) => model.id === id) ??
    (config ? customRestoreModels(config).find((model) => model.id === id) : undefined) ?? {
      id,
      name: id.replace(/^custom:/, ''),
      scale: 1,
      license: 'propio',
      nonCommercial: false,
    }
  )
}

export type { CustomRestoreModel }
