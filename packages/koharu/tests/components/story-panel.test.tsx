import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { StoryPanel } from '@/components/editor/StoryPanel'
import { pagesKey, projectKey, queryClient, type ProjectView } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type Change, type Layer, type PageSummary } from '@koharu/ipc/protocol'

function summary(id: string): PageSummary {
  return { id, size: { width: 100, height: 100 }, background: null, texts: 0, translated: 0 }
}

function project(ids: string[]): ProjectView {
  return {
    name: 'Book',
    page: ids[0] ?? null,
    pages: ids.map(summary),
    history: { steps: [], current: 0 },
    meta: {},
    revisions: {},
  }
}

function show(ids: string[], layers: Layer[] = []) {
  queryClient.setQueryData(projectKey, project(ids))
  for (const id of ids) {
    queryClient.setQueryData([...pagesKey, id], {
      page: { id, size: { width: 100, height: 100 }, background: null, layers },
      story: layers.map((layer) => layer.id),
    })
  }
}

function Panel({ ids, layers }: { ids: string[]; layers?: Layer[] }) {
  show(ids, layers)
  return <StoryPanel />
}

describe('StoryPanel', () => {
  it('stays up when a focused page is removed', () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1', 'p2', 'p3']} />
      </QueryClientProvider>,
    )

    fireEvent.focus(screen.getByRole('button', { name: 'Page 3' }))
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1', 'p2']} />
      </QueryClientProvider>,
    )

    expect(screen.getByRole('button', { name: 'Page 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Page 3' })).not.toBeInTheDocument()
  })

  it('unfolds the last run in flow under its page, before the next page', () => {
    const detail = 'Layout Oriental · CPU · LibTorch F32 (sin Vulkan) · 1920×1920'
    useKoharuStore.setState({
      pageRuns: {
        p1: {
          updatedAt: new Date(2026, 11, 31, 23, 36).getTime(),
          stages: { recognize: { state: 'done', detail } },
        },
      },
    })
    try {
      render(
        <QueryClientProvider client={queryClient}>
          <Panel ids={['p1', 'p2']} />
        </QueryClientProvider>,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Show or hide the last run summary' }))
      const line = screen.getByText(detail)
      // In flow inside its page's section, not an overlay: its box is not
      // positioned, the section is page 1's own, and the next page's heading
      // follows it, so the list measures the taller section.
      const box = line.closest('dl')?.parentElement
      expect(box).not.toHaveClass('absolute')
      expect(line.closest('section')).toContainElement(
        screen.getByRole('button', { name: 'Page 1' }),
      )
      const next = screen.getByRole('button', { name: 'Page 2' })
      expect(line.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally {
      useKoharuStore.setState({ pageRuns: {} })
    }
  })

  it('collapses and expands a page from its heading', () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1']} />
      </QueryClientProvider>,
    )

    const collapse = screen.getByRole('button', { name: 'Collapse page 1' })
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(collapse)
    expect(screen.getByRole('button', { name: 'Expand page 1' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('keeps a page heading above its blocks and lets an empty source be typed', async () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [] },
      translation: { content: [] },
    } as unknown as Layer
    const changed = {
      revision: '2',
      created: [],
      layers: [],
      pages: { added: [], removed: [], changed: [], reordered: false },
      history: { current: 1, steps: [] },
    } satisfies Change
    const edit = vi.spyOn(commands, 'edit').mockResolvedValue(changed)
    queryClient.setQueryData(projectKey, project(['p1', 'p2']))
    queryClient.setQueryData([...pagesKey, 'p1'], {
      page: { id: 'p1', size: { width: 100, height: 100 }, background: null, layers: [] },
      story: [],
    })
    queryClient.setQueryData([...pagesKey, 'p2'], {
      page: { id: 'p2', size: { width: 100, height: 100 }, background: null, layers: [block] },
      story: ['b1'],
    })
    render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )

    const heading = screen.getByRole('button', { name: 'Page 2' })
    const source = screen.getByPlaceholderText('Source text')
    expect(heading.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(heading.closest('h3')).not.toHaveClass('sticky')
    expect(source).toBeEnabled()
    fireEvent.change(source, { target: { value: 'Hello' } })
    fireEvent.blur(source)
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({
          ops: [
            expect.objectContaining({
              op: 'update_layer',
              layer: 'b1',
              patch: { source: { content: 'Hello' } },
            }),
          ],
        }),
      ),
    )
  })

  it('lets a just-typed translation be approved before it commits', async () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [{ insert: 'Hello' }] },
      translation: { content: [] },
    } as unknown as Layer
    render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1']} layers={[block]} />
      </QueryClientProvider>,
    )

    const approve = screen.getByRole('button', { name: 'Approve' })
    for (const name of [
      'Approve',
      'Mark doubtful',
      'Keep as alternative',
      'Cross-check the translation',
    ]) {
      const action = screen.getByRole('button', { name })
      expect(action).toHaveTextContent('')
      expect(action.querySelector('svg')).not.toBeNull()
    }
    fireEvent.focus(approve)
    expect(await screen.findByText('Approve')).toBeInTheDocument()
    expect(approve).toBeDisabled()
    fireEvent.change(screen.getByPlaceholderText('Write the translation…'), {
      target: { value: 'Hola' },
    })
    expect(approve).toBeEnabled()
  })

  it('highlights the focused block on the canvas and keeps review keys in its fields', () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [{ insert: 'Hello' }] },
      translation: { content: [{ insert: 'Hola' }] },
    } as unknown as Layer
    render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1']} layers={[block]} />
      </QueryClientProvider>,
    )

    const field = screen.getByPlaceholderText('Write the translation…')
    fireEvent.focus(field)
    expect(useKoharuStore.getState().storyHover).toBe('b1')
    // Ctrl+D toggles doubtful here instead of deselecting on the canvas,
    // and Tab goes to the next block instead of leaving the panel.
    expect(fireEvent.keyDown(field, { key: 'd', ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(field, { key: 'Tab' })).toBe(false)
    expect(fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })).toBe(false)
    fireEvent.blur(field)
    expect(useKoharuStore.getState().storyHover).toBeNull()
  })

  it('cross-checks the last focused field and writes only when its text is used', async () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [{ insert: 'Hello' }] },
      translation: { content: [{ insert: 'Hola' }] },
    } as unknown as Layer
    const contrast = vi
      .spyOn(commands, 'contrastBlock')
      .mockImplementation(async (_page, _block, field) => (field === 'source' ? 'Hello!' : 'Hola!'))
    const changed = {
      revision: '2',
      created: [],
      layers: [],
      pages: { added: [], removed: [], changed: [], reordered: false },
      history: { current: 1, steps: [] },
    } satisfies Change
    const edit = vi.spyOn(commands, 'edit').mockResolvedValue(changed)
    render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1']} layers={[block]} />
      </QueryClientProvider>,
    )

    // Before either field is focused the button acts on the translation;
    // focusing the source moves it there.
    expect(screen.getByRole('button', { name: 'Cross-check the translation' })).toBeInTheDocument()
    fireEvent.focus(screen.getByPlaceholderText('Source text'))
    fireEvent.click(screen.getByRole('button', { name: 'Cross-check the source text' }))
    expect(await screen.findByText('Hello!')).toBeInTheDocument()
    expect(screen.getByText('Current')).toBeInTheDocument()
    expect(screen.getByText('Other')).toBeInTheDocument()
    expect(screen.getByText('They differ')).toBeInTheDocument()
    expect(contrast).toHaveBeenCalledWith('p1', 'b1', 'source')
    // Leaving it writes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByText('Hello!')).not.toBeInTheDocument()
    expect(edit).not.toHaveBeenCalled()

    fireEvent.focus(screen.getByPlaceholderText('Write the translation…'))
    fireEvent.click(screen.getByRole('button', { name: 'Cross-check the translation' }))
    expect(await screen.findByText('Hola!')).toBeInTheDocument()
    expect(contrast).toHaveBeenCalledWith('p1', 'b1', 'translation')
    fireEvent.click(screen.getByRole('button', { name: 'Use this' }))
    expect(screen.queryByText('Hola!')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({
          ops: [expect.objectContaining({ op: 'set_text', layer: 'b1', text: 'Hola!' })],
        }),
      ),
    )
  })

  it('drops filtered-out page heights from the virtual list', async () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [{ insert: 'Hello' }] },
      translation: { content: [] },
    } as unknown as Layer
    const ids = ['p1', 'p2', 'p3']
    queryClient.setQueryData(projectKey, {
      ...project(ids),
      pages: ids.map((id) => ({ ...summary(id), texts: 5 })),
    })
    for (const id of ids) {
      queryClient.setQueryData([...pagesKey, id], {
        page: { id, size: { width: 100, height: 100 }, background: null, layers: [block] },
        story: ['b1'],
      })
    }
    const view = render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const total = () =>
      [...view.container.querySelectorAll<HTMLElement>('div[style]')]
        .map((element) => element.style.height)
        .filter((height) => height.endsWith('px'))
        .map((height) => Number.parseFloat(height))
    expect(Math.max(...total())).toBeGreaterThan(1000)
    fireEvent.doubleClick(screen.getByRole('button', { name: /^Approved/ }))
    await waitFor(() => expect(Math.max(...total())).toBe(0))
  })

  it('seeds the search with only the doubtful word, not the whole block', async () => {
    const block = {
      id: 'b1',
      name: 'b1',
      kind: 'block',
      visible: true,
      locked: false,
      opacity: 1,
      blend: 'normal',
      attributes: {},
      source: { content: [{ insert: "I'll kill you myself, SWORTE" }] },
      translation: { content: [] },
    } as unknown as Layer
    render(
      <QueryClientProvider client={queryClient}>
        <Panel ids={['p1']} layers={[block]} />
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Doubtful OCR word' }))
    const query = await screen.findByLabelText('Find…')
    expect(query).toHaveValue('SWORTE')
  })

  it('places the next page below a long filtered block and recalculates on clearing', async () => {
    const block = (id: string, source: string) =>
      ({
        id,
        name: id,
        kind: 'block',
        visible: true,
        locked: false,
        opacity: 1,
        blend: 'normal',
        attributes: {},
        source: { content: [{ insert: source }] },
        translation: { content: [] },
      }) as unknown as Layer
    const long =
      'Early in the 21st Century, the Tyrell Corporation advanced Robot evolution into the NEXUS phase - a being virtually identical to a human - known as a Replicant. '.repeat(
        4,
      )
    const ids = ['p1', 'p2']
    queryClient.setQueryData(projectKey, {
      ...project(ids),
      pages: ids.map((id) => ({ ...summary(id), texts: 1 })),
    })
    queryClient.setQueryData([...pagesKey, 'p1'], {
      page: {
        id: 'p1',
        size: { width: 100, height: 100 },
        background: null,
        layers: [block('b1', long)],
      },
      story: ['b1'],
    })
    queryClient.setQueryData([...pagesKey, 'p2'], {
      page: {
        id: 'p2',
        size: { width: 100, height: 100 },
        background: null,
        layers: [block('b2', 'Hello')],
      },
      story: ['b2'],
    })
    const view = render(
      <QueryClientProvider client={queryClient}>
        <StoryPanel />
      </QueryClientProvider>,
    )
    const startOf = (index: number) => {
      const item = view.container.querySelector<HTMLElement>(`[data-index="${index}"]`)
      const match = item?.style.transform.match(/translateY\((-?[\d.]+)px\)/)
      return match ? Number.parseFloat(match[1]) : Number.NaN
    }
    // Unfiltered, the second page follows the flat per-block estimate.
    expect(startOf(1)).toBe(64 + 124)
    const dot = screen.getByRole('button', { name: /^OCR · Untranslated/ })
    fireEvent.doubleClick(dot)
    // Filtered, the long block estimates from its text, well past the flat
    // 64 + 124 the next page's heading used to ride over its end with.
    await waitFor(() => expect(startOf(1)).toBeGreaterThan(300))
    fireEvent.doubleClick(dot)
    await waitFor(() => expect(startOf(1)).toBe(64 + 124))
  })
})
