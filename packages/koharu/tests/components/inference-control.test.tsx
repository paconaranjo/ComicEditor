import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { InferenceControl } from '@/components/editor/InferenceControl'
import { modelsKey, preferencesKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands } from '@koharu/ipc/protocol'

describe('InferenceControl stages', () => {
  it('toggles OCR', async () => {
    queryClient.setQueryData(preferencesKey, {
      pipeline: { translator: { model: null, target: 'es' }, restorer: {} },
    })
    queryClient.setQueryData(modelsKey, [])
    queryClient.setQueryData(projectKey, null)
    vi.spyOn(commands, 'listModels').mockResolvedValue([])
    render(
      <QueryClientProvider client={queryClient}>
        <InferenceControl disabled={false} onRun={vi.fn()} />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Processing settings' }))
    const stages = await screen.findByRole('button', { name: /^Stages/i })
    fireEvent.click(stages)
    const ocr = await screen.findByRole('button', { name: /OCR/i })
    expect(ocr).toHaveTextContent('Read each region.')
    expect(ocr).not.toHaveTextContent('Read the text inside each region.')
    expect(ocr).toHaveAccessibleName('OCR. Read the text inside each region.')
    expect(ocr).toHaveClass('w-full', 'max-w-full', 'min-w-0', 'whitespace-normal')
    expect(ocr.closest('.overflow-x-hidden')).not.toBeNull()
    fireEvent.focus(ocr)
    expect(await screen.findByText('Read the text inside each region.')).toBeInTheDocument()
    const transfer = screen.getByRole('button', { name: /Transfer/i })
    expect(transfer).toHaveTextContent('Texts from the reference.')
    expect(transfer).toHaveAccessibleName(
      'Transfer. Transfer turns on only with a confirmed alignment; passing texts turns it on.',
    )
    expect(transfer).toHaveAttribute('aria-disabled', 'true')
    expect(ocr).toHaveAttribute('aria-pressed', 'true')
    expect(ocr).toHaveClass('bg-primary/10')
    expect(ocr.querySelector('.border')).toBeNull()
    expect(ocr.lastElementChild?.querySelector('svg')).not.toBeNull()
    expect(ocr.lastElementChild).toHaveClass('opacity-100')
    fireEvent.click(ocr)
    expect(ocr).toHaveAttribute('aria-pressed', 'false')
    expect(ocr.lastElementChild).toHaveClass('opacity-0')
    expect(useKoharuStore.getState().processingStages).not.toContain('recognize')
    fireEvent.click(ocr)
    expect(useKoharuStore.getState().processingStages).toContain('recognize')
  })

  it('asks before OCR without Detection over pages with no blocks', async () => {
    queryClient.setQueryData(preferencesKey, {
      pipeline: { translator: { model: null, target: 'es' }, restorer: {} },
    })
    queryClient.setQueryData(modelsKey, [])
    queryClient.setQueryData(projectKey, {
      name: 'Book',
      page: 'p1',
      pages: [
        { id: 'p1', size: { width: 100, height: 100 }, background: null, texts: 0, translated: 0 },
        { id: 'p2', size: { width: 100, height: 100 }, background: null, texts: 2, translated: 0 },
      ],
      history: { steps: [], current: 0 },
      meta: {},
      revisions: {},
    })
    useKoharuStore.setState({ processingScope: 'project', processingStages: ['recognize'] })
    const onRun = vi.fn()
    render(
      <QueryClientProvider client={queryClient}>
        <InferenceControl disabled={false} onRun={onRun} />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run processing' }))
    expect(await screen.findByText('OCR without Detection?')).toBeInTheDocument()
    expect(onRun).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Run OCR only' }))
    expect(onRun).toHaveBeenCalledWith('project', ['recognize'])
  })

  it('can add Detection from the OCR warning', async () => {
    queryClient.setQueryData(preferencesKey, {
      pipeline: { translator: { model: null, target: 'es' }, restorer: {} },
    })
    queryClient.setQueryData(modelsKey, [])
    queryClient.setQueryData(projectKey, {
      name: 'Book',
      page: 'p1',
      pages: [
        { id: 'p1', size: { width: 100, height: 100 }, background: null, texts: 0, translated: 0 },
      ],
      history: { steps: [], current: 0 },
      meta: {},
      revisions: {},
    })
    useKoharuStore.setState({ processingScope: 'project', processingStages: ['recognize'] })
    const onRun = vi.fn()
    render(
      <QueryClientProvider client={queryClient}>
        <InferenceControl disabled={false} onRun={onRun} />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run processing' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add Detection and run' }))
    expect(onRun).toHaveBeenCalledWith('project', ['detect', 'recognize'])
    expect(useKoharuStore.getState().processingStages).toEqual(['detect', 'recognize'])
  })
})
