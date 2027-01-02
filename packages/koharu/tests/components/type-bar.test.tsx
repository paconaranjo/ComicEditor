import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { TypeBar } from '@/components/editor/TypeBar'
import { fontsKey, pageKey, preferencesKey, queryClient } from '@/lib/queries'
import { setStyle } from '@/lib/scene'
import { useKoharuStore } from '@/lib/store'
import { commands, type Change, type Layer, type Op, type Value } from '@koharu/ipc/protocol'

const bounds = { x: 0, y: 0, width: 80, height: 40 }
const content = [{ insert: 'Hello' }]
const base = { visible: true, locked: false, opacity: 1, blend: 'normal', attributes: {} } as const
const changed = {
  revision: '2',
  created: [],
  layers: [],
  pages: { added: [], removed: [], changed: [], reordered: false },
  history: { current: 1, steps: [] },
} satisfies Change

/** Shows the type bar on `layers`, all selected, and spies on the edits it sends. */
function showBar(layers: Layer[], readingOrder: 'manga' | 'western' = 'manga') {
  queryClient.setQueryData(pageKey, { id: 'p', size: bounds, background: null, layers })
  queryClient.setQueryData(preferencesKey, {
    renderer: {},
    pipeline: { detector: { reading_order: readingOrder } },
  })
  queryClient.setQueryData(fontsKey, [])
  useKoharuStore.setState({
    selectedLayers: layers.map(({ id }) => id),
    selectionBounds: bounds,
    typeBarProfile: null,
    typeBarGroups: {
      western: ['case', 'fit', 'hyphenation', 'blockType'],
      oriental: ['direction', 'orientation', 'ruby', 'emphasis'],
      specialized: ['opacity', 'contrast'],
    },
  })
  const edit = vi.spyOn(commands, 'edit').mockResolvedValue(changed)
  render(
    <QueryClientProvider client={queryClient}>
      <TypeBar />
    </QueryClientProvider>,
  )
  return edit
}

/** Whether `op` changes a frame: a text's own, or a block's translation's. */
function framed(op: Op): boolean {
  if (op.op !== 'update_layer') return false
  const patch = op.patch as { frame?: Value; translation?: { frame?: Value } }
  return patch.frame !== undefined || patch.translation?.frame !== undefined
}

/** Selects a balloon's translation in a path and one outside balloons in a box, both fitted by
 * `fit`, then a growing box, point text, and a block not translated yet, and picks `choice` in
 * the type bar's font size menu. Returns the frame ops of each edit it sent. */
async function chooseSize(fit: 'none' | 'best', choice: string): Promise<() => Op[][]> {
  const layers: Layer[] = [
    {
      ...base,
      id: 'balloon',
      name: 'balloon',
      kind: 'block',
      source: { content },
      translation: { content, frame: { path: { path: 'M0 0H80V40H0Z', fit } } },
    },
    {
      ...base,
      id: 'sign',
      name: 'sign',
      kind: 'block',
      source: { content },
      translation: { content, frame: { box: { bounds, fit } } },
    },
    {
      ...base,
      id: 'note',
      name: 'note',
      kind: 'text',
      content,
      frame: { box: { bounds, fit: 'grow' } },
    },
    { ...base, id: 'caption', name: 'caption', kind: 'text', content, frame: 'point' },
    {
      ...base,
      id: 'untranslated',
      name: 'untranslated',
      kind: 'block',
      source: { content, frame: { box: { bounds } } },
    },
  ]
  const edit = showBar(layers)
  fireEvent.click(screen.getByLabelText('Choose font size'))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: choice }))
  return () => edit.mock.calls.map(([{ ops }]) => ops.filter(framed))
}

const translated = (layer: string, frame: 'box' | 'path', fit: string): Op => ({
  op: 'update_layer',
  layer,
  patch: { translation: { frame: { [frame]: { fit } } } },
})

describe('type bar font size', () => {
  it("stops each fitted frame, a box or a path, fitting a chosen size, in the size's step", async () => {
    const frameEdits = await chooseSize('best', '24')
    await waitFor(() =>
      expect(frameEdits()).toEqual([
        [
          translated('balloon', 'path', 'none'),
          translated('sign', 'box', 'none'),
          translated('untranslated', 'box', 'none'),
        ],
      ]),
    )
  })

  it('fits each frame, a box or a path, for Auto, leaving texts without one alone', async () => {
    const frameEdits = await chooseSize('none', 'Auto')
    await waitFor(() =>
      expect(frameEdits()).toEqual([
        [
          translated('balloon', 'path', 'best'),
          translated('sign', 'box', 'best'),
          { op: 'update_layer', layer: 'note', patch: { frame: { box: { fit: 'best' } } } },
          translated('untranslated', 'box', 'best'),
        ],
      ]),
    )
  })
})

describe('type bar on locked texts', () => {
  it('changes the selected texts not locked, themselves or by a group, in one step', async () => {
    const text = (id: string, locked = false): Layer => ({
      ...base,
      id,
      name: id,
      locked,
      kind: 'text',
      content,
      frame: 'point',
    })
    const group: Layer = {
      ...base,
      id: 'group',
      name: 'group',
      locked: true,
      kind: 'group',
      children: [text('grouped')],
    }
    const edit = showBar([text('free'), text('held', true), group])
    fireEvent.click(screen.getByLabelText('Vertical'))
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1))
    expect(edit.mock.calls[0][0].ops).toEqual([
      { op: 'update_layer', layer: 'free', patch: { direction: 'vertical' } },
    ])
  })

  it('takes no input when every selected text is locked', () => {
    showBar([{ ...base, id: 'held', name: 'held', locked: true, kind: 'text', content }])
    expect(screen.getByTestId('type-bar')).toHaveAttribute('inert')
  })
})

describe('restyling a text', () => {
  it('takes its characters own size off and keeps their ruby', async () => {
    const edit = vi.spyOn(commands, 'edit').mockResolvedValue(changed)
    const spans = [{ insert: 'sword', ruby: 'Excalibur', attributes: { size: 40, weight: 700 } }]
    const layer: Layer = { ...base, id: 't', name: 't', kind: 'text', content: spans }
    await setStyle([layer], { chars: { size: 24 } })
    expect(edit.mock.lastCall?.[0].ops[1]).toEqual({
      op: 'set_rich_text',
      layer: 't',
      spans: [{ insert: 'sword', ruby: 'Excalibur', attributes: { weight: 700 } }],
    })
  })
})

describe('type bar wheel', () => {
  it('makes one change of its notches, to the text it turned over', async () => {
    const layers: Layer[] = ['a', 'b'].map((id) => ({
      ...base,
      id,
      name: id,
      kind: 'text',
      content,
      frame: 'point',
      style: { chars: { size: 20 } },
    }))
    const edit = showBar(layers)
    const preview = vi.spyOn(commands, 'preview').mockResolvedValue(null)
    act(() => useKoharuStore.setState({ selectedLayers: ['a'] }))
    const field = screen.getByTestId('type-size')
    field.focus()
    for (let notch = 0; notch < 3; notch++) fireEvent.wheel(field, { deltaY: -100 })
    act(() => useKoharuStore.setState({ selectedLayers: ['b'] }))

    await waitFor(() => expect(edit).toHaveBeenCalled())
    expect(edit.mock.calls.map(([{ ops }]) => ops)).toEqual([
      [{ op: 'update_layer', layer: 'a', patch: { style: { chars: { size: 23 } } } }],
    ])
    expect(preview).toHaveBeenCalled()
  })
})

describe('western type bar group', () => {
  const block: Layer = {
    ...base,
    id: 'balloon',
    name: 'balloon',
    kind: 'block',
    role: 'text',
    source: { content },
    translation: { content: [{ insert: 'Hello there.' }], frame: { box: { bounds, fit: 'none' } } },
  }

  it('swaps the manga four for case, fit, hyphenation and block type', async () => {
    const edit = showBar([block], 'western')
    expect(screen.queryByLabelText('Vertical')).toBeNull()
    expect(screen.getByLabelText('Uppercase / Sentence case')).toBeTruthy()
    expect(screen.getByLabelText('Fit to balloon')).toBeTruthy()
    expect(screen.getByLabelText('Hyphenation')).toBeTruthy()
    expect(screen.getByLabelText('Block type')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Fit to balloon'))
    fireEvent.click(screen.getByLabelText('Hyphenation'))
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(2))
    expect(edit.mock.calls.map(([{ ops }]) => ops)).toEqual([
      [
        {
          op: 'update_layer',
          layer: 'balloon',
          patch: { translation: { frame: { box: { fit: 'best' } } } },
        },
      ],
      [
        {
          op: 'update_layer',
          layer: 'balloon',
          patch: { translation: { style: { hyphenation: false } } },
        },
      ],
    ])
  })

  it('recases the translation and changes the block type', async () => {
    const edit = showBar([block], 'western')
    fireEvent.click(screen.getByLabelText('Uppercase / Sentence case'))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Uppercase/ }))
    fireEvent.click(screen.getByLabelText('Block type'))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Caption|Narration/ }))
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(2))
    expect(edit.mock.calls.map(([{ ops }]) => ops)).toEqual([
      [{ op: 'set_rich_text', layer: 'balloon', spans: [{ insert: 'HELLO THERE.' }] }],
      [{ op: 'update_layer', layer: 'balloon', patch: { role: 'narration' } }],
    ])
  })

  it('keeps the manga group in manga reading order', () => {
    showBar([block], 'manga')
    expect(screen.getByLabelText('Vertical')).toBeTruthy()
    expect(screen.queryByLabelText('Block type')).toBeNull()
  })

  it('hides profiles and Customize behind one icon-only button, with no top row', async () => {
    showBar([block], 'western')
    const button = screen.getByLabelText('Bar profile: Western')
    expect(button.textContent).toBe('')
    expect(screen.queryByRole('button', { name: 'Western' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Customize' })).toBeNull()
    fireEvent.click(button)
    expect(await screen.findByRole('menuitemradio', { name: 'Western' })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'Oriental' })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'Specialized' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Customize' })).toBeTruthy()
  })

  it('customizes the western group with an oriental tool, without duplicating it', async () => {
    showBar([block], 'western')
    fireEvent.click(screen.getByLabelText('Bar profile: Western'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Customize' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ruby' }))
    expect(screen.getAllByLabelText('Ruby')).toHaveLength(1)
    expect(useKoharuStore.getState().typeBarGroups.western).toEqual([
      'case',
      'fit',
      'hyphenation',
      'blockType',
      'ruby',
    ])
    expect(useKoharuStore.getState().typeBarGroups.oriental).toContain('ruby')
  })

  it('keeps the customize panel bounded, its columns scrolling inside', async () => {
    showBar([block], 'western')
    fireEvent.click(screen.getByLabelText('Bar profile: Western'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Customize' }))
    const panel = screen.getByTestId('type-bar-customize')
    // The bar's shell is `w-max`, so an unbounded panel stretches across the
    // canvas; its columns must scroll inside instead of growing its height.
    expect(panel.className).toContain('max-w-2xl')
    const scrollers = panel.querySelectorAll('.overflow-y-auto')
    expect(scrollers.length).toBe(2)
    scrollers.forEach((scroller) => expect(scroller.className).toContain('max-h-[50vh]'))
  })

  it('offers balloon vectors and nodes in the specialized profile', async () => {
    const inside: Layer = {
      ...base,
      id: 'holder',
      name: 'holder',
      kind: 'balloon',
      outline: 'M0 0H80V40H0Z',
      children: [block],
    }
    showBar([inside], 'western')
    act(() => useKoharuStore.setState({ tool: 'select', vectorLink: true }))
    fireEvent.click(screen.getByLabelText(/Bar profile:/))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Specialized' }))
    const balloonVectors = screen.getByLabelText('Balloon vectors')
    expect(balloonVectors).not.toBeDisabled()
    expect(screen.getByLabelText('Nodes and handles')).not.toBeDisabled()
    const action = vi.spyOn(commands, 'vectorAction').mockResolvedValue(null)
    fireEvent.click(balloonVectors)
    expect(useKoharuStore.getState().tool).toBe('balloon_vectors')
    // The link switch starts on; the vector buttons reach the canvas.
    expect(screen.getByLabelText('Link text to outline')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Smooth' }))
    await waitFor(() => expect(action).toHaveBeenCalledWith('smooth'))
    fireEvent.click(screen.getByLabelText('Nodes and handles'))
    expect(useKoharuStore.getState().tool).toBe('direct_select')
  })

  it('disables balloon vectors for a text outside a balloon', async () => {
    showBar([block], 'western')
    act(() => useKoharuStore.setState({ tool: 'select' }))
    fireEvent.click(screen.getByLabelText(/Bar profile:/))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Specialized' }))
    expect(screen.getByLabelText('Balloon vectors')).toBeDisabled()
    expect(screen.getByLabelText('Nodes and handles')).not.toBeDisabled()
  })

  it('shows opacity and cross-check in the specialized profile', async () => {
    const edit = showBar([block], 'western')
    fireEvent.click(screen.getByLabelText(/Bar profile:/))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Specialized' }))
    expect(screen.queryByLabelText('Block type')).toBeNull()
    expect(screen.getByLabelText('Cross-check')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Opacity'))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '50%' }))
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1))
    expect(edit.mock.calls[0][0].ops).toEqual([
      { op: 'update_layer', layer: 'balloon', patch: { opacity: 0.5 } },
    ])
  })
})
