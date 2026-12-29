import { QueryClientProvider } from '@tanstack/react-query'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { Reader } from '@/components/editor/Reader'
import { preferencesKey, projectKey, queryClient, type ProjectView } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type PageSummary } from '@koharu/ipc/protocol'

function summary(id: string): PageSummary {
  return { id, size: { width: 100, height: 100 }, background: null, texts: 0, translated: 0 }
}

describe('Reader fullscreen', () => {
  it('still takes the window when the native fullscreen request is a no-op', async () => {
    const project: ProjectView = {
      name: 'Book',
      page: 'p1',
      pages: [summary('p1'), summary('p2')],
      history: { steps: [], current: 0 },
      meta: {},
      revisions: {},
    }
    queryClient.setQueryData(projectKey, project)
    queryClient.setQueryData(preferencesKey, { pipeline: { detector: {} } })
    vi.spyOn(commands, 'show').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'fit').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'setViewport').mockResolvedValue(undefined as never)
    const window = getCurrentWindow() as unknown as {
      isFullscreen: ReturnType<typeof vi.fn>
      setFullscreen: ReturnType<typeof vi.fn>
    }
    // The reported Windows dev failure: the request resolves, the window never changes,
    // and HTML fullscreen refuses too.
    window.isFullscreen.mockResolvedValue(false)
    window.setFullscreen.mockResolvedValue(undefined)
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        throw new Error('refused')
      }),
    })

    render(
      <QueryClientProvider client={queryClient}>
        <Reader />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }))
    await waitFor(() => expect(useKoharuStore.getState().readerFullscreen).toBe(true))
    expect(window.setFullscreen).toHaveBeenCalledWith(true)
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }))
    await waitFor(() => expect(useKoharuStore.getState().readerFullscreen).toBe(false))
  })
})
