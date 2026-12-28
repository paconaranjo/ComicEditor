import type { ParseKeys, TFunction } from 'i18next'

/** A user-facing summary of an error, with the original message kept as its technical detail. */
export interface DescribedError {
  summary: string
  detail: string
}

/** Common native and provider failures, matched by the words their messages already carry. The
 * desktop returns plain strings, so this keeps the interface language first without hiding the
 * original detail needed for a report. */
const kinds: Array<[RegExp, ParseKeys]> = [
  [/no project is open|no page is shown|no agent model|sin modelo/i, 'errors.noProject'],
  [
    /out of memory|doesn't fit in free memory|allocation failed|memory allocation/i,
    'errors.outOfMemory',
  ],
  [
    /permission denied|access denied|unauthorized|forbidden|api key|sign-in|signed in|expired/i,
    'errors.permissionDenied',
  ],
  [/already exists/i, 'errors.alreadyExists'],
  [
    /couldn't load|model|ocr|llama|catalog|quantization|panicked|returned no image/i,
    'errors.modelFailed',
  ],
  [
    /not found|no such file|catalog has no|names no model|no extension|no layer|page is gone/i,
    'errors.notFound',
  ],
  [
    /download|network|fetch|connection|timed out|timeout|answered \d{3}|request failed|http/i,
    'errors.networkFailed',
  ],
  [/import too large/i, 'errors.importTooLarge'],
  [
    /invalid|corrupt|parse|isn't valid|not a web page|too large|holds no images|has no pages/i,
    'errors.invalidData',
  ],
  [/failed to (read|open|create|delete|write|extract)|clipboard|archive/i, 'errors.fileFailed'],
  [/cancelled|canceled|stopped/i, 'errors.cancelled'],
]

/** The summary and technical detail for `error`, in the interface language `t` speaks. */
export function describeError(error: unknown, t: TFunction): DescribedError {
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const kind = kinds.find(([pattern]) => pattern.test(detail))?.[1]
  return {
    summary: t(kind ?? 'errors.unknown'),
    detail: detail.trim(),
  }
}

/** `error` as one visible message: its translated summary first, then the original detail. */
export function formatError(error: unknown, t: TFunction): string {
  const { summary, detail } = describeError(error, t)
  return detail ? `${summary}\n${t('errors.technicalDetail')}: ${detail}` : summary
}
