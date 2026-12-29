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
    expect(ocr).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(ocr)
    expect(useKoharuStore.getState().processingStages).not.toContain('recognize')
    fireEvent.click(ocr)
    expect(useKoharuStore.getState().processingStages).toContain('recognize')
  })
})
