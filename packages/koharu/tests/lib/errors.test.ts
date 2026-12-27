import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { describeError, formatError } from '@/lib/errors'
import i18n from '@/lib/i18n'

describe('error descriptions', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('es-ES')
  })

  afterAll(async () => {
    await i18n.changeLanguage('en-US')
  })

  it('summarizes a model failure in Spanish and keeps the technical detail', () => {
    const error = "couldn't load Surya OCR 2.5: the catalog has no surya-ocr-2.5"

    expect(describeError(error, i18n.t)).toEqual({
      summary: 'No se pudo cargar el modelo o no respondió.',
      detail: error,
    })
    expect(formatError(error, i18n.t)).toContain(`Detalle técnico: ${error}`)
  })

  it('summarizes common native failures in Spanish', () => {
    expect(describeError('no project is open', i18n.t).summary).toBe(
      'Abre un proyecto y elige un modelo primero.',
    )
    expect(describeError('GitHub answered 503', i18n.t).summary).toBe(
      'Falló la conexión o la descarga.',
    )
    expect(describeError(new Error('permission denied'), i18n.t).summary).toBe(
      'Se denegó el acceso. Revisa la clave o el inicio de sesión.',
    )
    expect(describeError('import too large: over 8192 MiB of pages', i18n.t).summary).toBe(
      'La importación es demasiado grande y se rechazó antes de leerla.',
    )
  })

  it('keeps an unknown error as technical detail under a Spanish summary', () => {
    expect(formatError('boom', i18n.t)).toBe(
      'La aplicación nativa devolvió un error desconocido.\nDetalle técnico: boom',
    )
  })
})
