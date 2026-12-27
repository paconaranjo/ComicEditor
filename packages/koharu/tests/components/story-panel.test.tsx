import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { StoryPanel } from '@/components/editor/StoryPanel'
import { pagesKey, projectKey, queryClient, type ProjectView } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import type { Layer, PageSummary } from '@koharu/ipc/protocol'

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

  it('lets a just-typed translation be approved before it commits', () => {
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
})
