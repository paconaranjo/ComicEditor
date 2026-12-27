import type { Detector, Inpainter, Model, Recognizer } from '@koharu/ipc/protocol'

/** The pipeline's models by id, as the backend names them; product names stay untranslated. */
export const detectors: Record<Detector, string> = {
  'koharu-layout-highres': 'Layout Oriental',
  'koharu-western-shadow': 'Layout Mixto',
  'occidental-completo': 'Layout Occidental',
}

export const recognizers: Record<Recognizer, string> = {
  'manga-ocr-ar': 'Manga OCR AR',
  'baberu-ocr': 'Baberu OCR',
  'hayai-ocr': 'Hayai OCR',
  'paddle-ocr-vl': 'PaddleOCR-VL 1.8 Manga (japonés/coreano/chino)',
  'rapid-ocr': 'RapidOCR PP-OCRv5 (occidental)',
  'surya-ocr': 'Surya OCR 2.5',
  'vision-ocr': 'Qwen3-VL 4B',
  'mistral-ocr': 'Mistral OCR nube',
}

export const inpainters: Record<Inpainter, string> = {
  lama: 'LaMa',
  'flux3-klein': 'FLUX.3 Klein',
  'qwen-image': 'Qwen-Image 2.1 Turbo',
  'qwen-image-uncensored': 'Qwen-Image 2.1 Uncensored',
  'ideogram-4.6': 'Ideogram 4.6 dev',
}

/** Off, then rig's portable reasoning levels, lowest first, as the settings write them. */
export const REASONING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** A model's name, or its reference when the list doesn't have it. */
export function modelName(models: Model[], reference: string | null | undefined): string {
  if (!reference) return ''
  return models.find((model) => model.reference === reference)?.name ?? reference
}

/** A model's vendor, from its `vendor/model` reference. */
export function vendorOf(reference: string): string {
  return reference.split('/', 1)[0] ?? reference
}

/** Where a model sits in the picker: the user's favorites first, then the ones recommended for
 * the target language, then the rest under their vendors. */
export type ModelSection = 'favorites' | 'recommended' | 'all'

/** The favorites as stored: a JSON list of references, anything else read as none. */
export function parseFavorites(stored: string | null): string[] {
  if (!stored) return []
  try {
    const parsed: unknown = JSON.parse(stored)
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((item): item is string => typeof item === 'string'))]
      : []
  } catch {
    return []
  }
}

/** The favorites with `reference` starred or unstarred, a new favorite last. */
export function toggleFavorite(favorites: string[], reference: string): string[] {
  return favorites.includes(reference)
    ? favorites.filter((favorite) => favorite !== reference)
    : [...favorites, reference]
}

/** How well a model family suits translating into a language, by the patterns its reference and
 * name carry. Translation specialists lead, then the strong multilingual generalists; a language
 * a family is known for lifts it, as PLaMo for Japanese or Mistral for French. This is a
 * shortlist for the picker's top, not a benchmark: the full list stays under it. */
const FAMILIES: { pattern: RegExp; score: number; languages?: Record<string, number> }[] = [
  { pattern: /hy-mt/, score: 100, languages: { zh: 5, yue: 5, ko: 5 } },
  { pattern: /index-translate/, score: 95, languages: { ja: 10, zh: 5, en: 5 } },
  { pattern: /plamo/, score: 70, languages: { ja: 40, en: 10 } },
  { pattern: /gemini/, score: 88 },
  { pattern: /claude/, score: 86 },
  { pattern: /gpt-(?:[45]|oss)/, score: 82 },
  { pattern: /gemma/, score: 80 },
  { pattern: /qwen/, score: 78, languages: { zh: 17, yue: 17, ko: 10, ja: 5 } },
  { pattern: /mistral|ministral|mixtral/, score: 76, languages: { fr: 16, es: 4, it: 4, pt: 4 } },
  { pattern: /deepseek/, score: 74, languages: { zh: 14, yue: 14 } },
  { pattern: /llama/, score: 72 },
  { pattern: /grok/, score: 70 },
]

/** A model's recommendation score for `target`, or 0 when no family claims it. A bigger variant
 * of a family edges out a smaller one, and a preview or uncensored variant gives a little back. */
function recommendationScore(model: Model, target: string): number {
  const text = `${model.reference} ${model.name}`.toLocaleLowerCase()
  const family = FAMILIES.find(({ pattern }) => pattern.test(text))
  if (!family) return 0
  const language = target.split('-')[0] ?? target
  const size = Number(text.match(/(\d+(?:\.\d+)?)\s*b\b/)?.[1] ?? 0)
  return (
    family.score +
    (family.languages?.[language] ?? 0) +
    Math.min(size, 35) / 10 -
    (/uncensored/.test(text) ? 2 : 0) -
    (/preview/.test(text) ? 3 : 0)
  )
}

/** The models with each reference once, first occurrence kept: a vendor's catalog can list the
 * same model twice (Copilot's does, for example `copilot/gpt-4o` and `copilot/gpt-4.1`), and
 * the picker's rows are keyed by reference, so a repeat would collide. Distinct references are
 * never hidden. */
function uniqueModels(models: Model[]): Model[] {
  const seen = new Set<string>()
  return models.filter((model) => {
    if (seen.has(model.reference)) return false
    seen.add(model.reference)
    return true
  })
}

/** The models recommended for translating into `target`, best first: at most `limit`, at most two
 * of a vendor so a long catalog can't fill the section with one family's variants. */
export function recommendedModels(models: Model[], target: string, limit = 6): Model[] {
  const perVendor = new Map<string, number>()
  return uniqueModels(models)
    .map((model) => ({ model, score: recommendationScore(model, target) }))
    .filter(({ score }) => score >= 70)
    .sort((left, right) => right.score - left.score)
    .filter(({ model }) => {
      const taken = perVendor.get(model.vendor) ?? 0
      if (taken >= 2) return false
      perVendor.set(model.vendor, taken + 1)
      return true
    })
    .slice(0, limit)
    .map(({ model }) => model)
}

/** The picker's order: favorites in the order they were starred, then the recommended for
 * `target` (none without a target, as in the agent's picker), then the rest grouped by vendor in
 * the order the vendors first come. Each model once, with its section. */
export function orderModels(
  input: Model[],
  favorites: string[],
  target?: string,
): { model: Model; section: ModelSection }[] {
  const models = uniqueModels(input)
  const byReference = new Map(models.map((model) => [model.reference, model]))
  const starred = favorites.flatMap((reference) => byReference.get(reference) ?? [])
  const taken = new Set(starred.map((model) => model.reference))
  const recommended = (target ? recommendedModels(models, target) : []).filter(
    (model) => !taken.has(model.reference),
  )
  for (const model of recommended) taken.add(model.reference)
  const rest = models.filter((model) => !taken.has(model.reference))
  const vendors = [...new Set(rest.map((model) => model.vendor))]
  return [
    ...starred.map((model) => ({ model, section: 'favorites' as const })),
    ...recommended.map((model) => ({ model, section: 'recommended' as const })),
    ...vendors.flatMap((vendor) =>
      rest
        .filter((model) => model.vendor === vendor)
        .map((model) => ({ model, section: 'all' as const })),
    ),
  ]
}
