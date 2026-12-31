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

  it('leaves HTML fullscreen on unmount when the native request was a no-op', async () => {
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
    window.isFullscreen.mockResolvedValue(false)
    window.setFullscreen.mockResolvedValue(undefined)
    let fullscreenElement: Element | null = null
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => fullscreenElement,
    })
    const exitFullscreen = vi.fn(async () => {
      fullscreenElement = null
    })
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: exitFullscreen,
    })
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        fullscreenElement = document.documentElement
      }),
    })

    const view = render(
      <QueryClientProvider client={queryClient}>
        <Reader />
      </QueryClientProvider>,
    )
    // Hidden controls do not intercept page-turn clicks.
    const fullscreenButton = screen.getByRole('button', { name: 'Fullscreen' })
    expect(fullscreenButton.parentElement).toHaveClass('pointer-events-none')
    fireEvent.click(fullscreenButton)
    await waitFor(() => expect(useKoharuStore.getState().readerFullscreen).toBe(true))
    expect(fullscreenElement).toBe(document.documentElement)

    view.unmount()
    expect(exitFullscreen).toHaveBeenCalled()
  })
})

describe('Reader thumbnails', () => {
  it('opens with M, marks the current page without a frame, and jumps on a thumbnail', async () => {
    const project: ProjectView = {
      name: 'Book',
      page: 'p2',
      pages: [summary('p1'), summary('p2'), summary('p3'), summary('p4')],
      history: { steps: [], current: 0 },
      meta: {},
      revisions: {},
    }
    queryClient.setQueryData(projectKey, project)
    queryClient.setQueryData(preferencesKey, { pipeline: { detector: {} } })
    const show = vi.spyOn(commands, 'show').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'fit').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'setViewport').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'getPageThumbnail').mockResolvedValue([1, 2, 3] as never)

    render(
      <QueryClientProvider client={queryClient}>
        <Reader />
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('group', { name: 'Page thumbnails' })).not.toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'm', code: 'KeyM' })
    const strip = await screen.findByRole('group', { name: 'Page thumbnails' })
    expect(strip).toBeInTheDocument()
    expect(screen.getByText('Page 2 of 4')).toBeInTheDocument()
    const current = screen.getByRole('button', { name: 'Go to page 2' })
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current.className).toContain('opacity-100')
    expect(current.className).toContain('scale-105')
    expect(current.className).not.toContain('border')
    expect(screen.getByRole('button', { name: 'Go to page 1' }).className).toContain('opacity-45')
    await waitFor(() => expect(commands.getPageThumbnail).toHaveBeenCalled())

    show.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 4' }))
    await waitFor(() => expect(show).toHaveBeenCalledWith('p4', null))
    // The bar stays open after the jump.
    expect(screen.getByRole('group', { name: 'Page thumbnails' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('slider', { name: 'Reading progress' }), {
      target: { value: '0' },
    })
    await waitFor(() => expect(show).toHaveBeenLastCalledWith('p1', null))

    fireEvent.keyDown(document, { key: 'm', code: 'KeyM' })
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Page thumbnails' })).not.toBeInTheDocument(),
    )
  })
})

describe('Reader guided', () => {
  it('frames panels without a frame or numbers and advances by panel', async () => {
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
    const setCamera = vi.spyOn(commands, 'setCamera').mockResolvedValue(undefined as never)
    vi.spyOn(commands, 'query').mockImplementation(
      async (query: { query: string; page?: string }) => {
        if (query.query !== 'get_page') return undefined as never
        return {
          id: query.page,
          size: { width: 100, height: 100 },
          background: null,
          layers: [
            {
              id: 'a',
              name: 'Panel',
              visible: true,
              locked: false,
              opacity: 1,
              blend: 'normal',
              attributes: {},
              kind: 'panel',
              outline: 'M0 0 H50 V50 H0 Z',
              children: [],
            },
            {
              id: 'b',
              name: 'Panel',
              visible: true,
              locked: false,
              opacity: 1,
              blend: 'normal',
              attributes: {},
              kind: 'panel',
              outline: 'M50 50 H100 V100 H50 Z',
              children: [],
            },
          ],
        } as never
      },
    )
    useKoharuStore.setState({ camera: { zoom: 1, x: 0, y: 0, turn: 0, about_x: 0, about_y: 0 } })
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })

    render(
      <QueryClientProvider client={queryClient}>
        <Reader />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Guided' }))
    await waitFor(() => expect(setCamera).toHaveBeenCalled())
    const first = setCamera.mock.calls.at(-1)?.[0] as { zoom: number; x: number; y: number }
    expect(25 * first.zoom + first.x).toBeCloseTo(window.innerWidth / 2)
    expect(screen.queryByText(/Panel 1/)).not.toBeInTheDocument()

    setCamera.mockClear()
    fireEvent.keyDown(document, { key: ' ', code: 'Space' })
    await waitFor(() => expect(setCamera).toHaveBeenCalled())
    const second = setCamera.mock.calls.at(-1)?.[0] as { zoom: number; x: number; y: number }
    expect(75 * second.zoom + second.x).toBeCloseTo(window.innerWidth / 2)
    expect(commands.show).not.toHaveBeenCalledWith('p2', null)
  })
})
