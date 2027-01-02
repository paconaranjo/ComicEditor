import { describe, expect, it } from 'vitest'

import {
  agentDisplayName,
  receiveDownload,
  receivePipeline,
  sanitizeDictionaryVariants,
  sanitizeProcessingStages,
  stageSelectionDiagnostic,
  useKoharuStore,
} from '@/lib/store'

describe('editor state', () => {
  it('retains failed downloads until they are dismissed', () => {
    useKoharuStore.setState({ downloads: {} })
    receiveDownload({
      state: { Failed: 'network unavailable' },
      id: 9,
      name: 'weights.bin',
      completed: 0,
      total: 0,
    })
    expect(useKoharuStore.getState().downloads[9]).toMatchObject({
      state: { Failed: 'network unavailable' },
      name: 'weights.bin',
    })

    useKoharuStore.getState().dismissDownload(9)
    expect(useKoharuStore.getState().downloads[9]).toBeUndefined()
  })

  it('shows the custom agent name, or Koharu while it is empty', () => {
    expect(agentDisplayName('')).toBe('Koharu')
    expect(agentDisplayName('   ')).toBe('Koharu')
    expect(agentDisplayName('  Calci  ')).toBe('Calci')
  })

  it('keeps the last stage summary per page after the run', () => {
    useKoharuStore.setState({ jobs: {}, pageRuns: {} })
    receivePipeline({
      kind: 'progress',
      run: 1 as never,
      page: 'page-1' as never,
      stage: 'detect',
      completed: 1,
      total: 1,
      detail: 'occidental en sombra · 12 globos · 2 textos rescatados por ogkalu',
    })
    receivePipeline({
      kind: 'finished',
      run: 1 as never,
      page: 'page-1' as never,
      stage: 'detect',
    })
    expect(useKoharuStore.getState().pageRuns['page-1']?.stages.detect).toEqual({
      state: 'done',
      detail: 'occidental en sombra · 12 globos · 2 textos rescatados por ogkalu',
    })
  })

  it('never leaves the stage selection empty or unknown', () => {
    expect(sanitizeProcessingStages([])).toEqual(['detect', 'recognize', 'inpaint', 'translate'])
    expect(sanitizeProcessingStages(['transfer', 'recognize', 'detect'])).toEqual([
      'detect',
      'recognize',
    ])
    useKoharuStore.getState().setProcessingStages([])
    expect(useKoharuStore.getState().processingStages).toContain('recognize')
  })

  it('keeps only known languages in the dictionary variant choice', () => {
    expect(sanitizeDictionaryVariants(null)).toEqual({})
    expect(sanitizeDictionaryVariants('MX')).toEqual({})
    expect(sanitizeDictionaryVariants({ es: 'MX', en: 'GB', de: 'DE', fr: 3 })).toEqual({
      es: 'MX',
      en: 'GB',
    })
    useKoharuStore.getState().setDictionaryVariant('es', 'ANY')
    expect(useKoharuStore.getState().dictionaryVariants).toEqual({ es: 'ANY' })
    useKoharuStore.setState({ dictionaryVariants: {} })
  })

  it('logs stage names only, never unknown saved values', () => {
    expect(
      stageSelectionDiagnostic(['recognize', 'private-value', 42], ['detect', 'recognize']),
    ).toEqual({
      saved: ['recognize', 'unknown', 'unknown'],
      sanitized: ['detect', 'recognize'],
    })
    expect(stageSelectionDiagnostic(undefined, ['recognize'])).toEqual({
      saved: ['unknown'],
      sanitized: ['recognize'],
    })
  })

  it('defaults paint brush color to pure white (#FFFFFF)', () => {
    expect(useKoharuStore.getState().brush.color).toBe('#FFFFFF')
  })
})
