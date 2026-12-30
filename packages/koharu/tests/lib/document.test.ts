import { describe, expect, it } from 'vitest'

import {
  blockStatus,
  dropMoves,
  layerActions,
  layerRows,
  numbering,
  removableLayers,
  reviewIssues,
  translucentBlocks,
  type BlockLayer,
} from '@/lib/document'
import type { Layer } from '@koharu/ipc/protocol'

/** A shown, unlocked layer of `kind` holding `children`, with only what dropping reads. */
function layer(id: string, kind: Layer['kind'], children: Layer[] = []): Layer {
  return { id, kind, visible: true, locked: false, opacity: 1, children } as unknown as Layer
}

const locked = (layer: Layer): Layer => ({ ...layer, locked: true })

describe('dropMoves', () => {
  it('counts each move after the ones before it, so dragged layers keep their order', () => {
    const page = ['a', 'b', 'c', 'd'].map((id) => layer(id, 'raster'))
    expect(dropMoves(page, ['a', 'b'], { target: 'd', zone: 'after' })).toEqual([
      { layer: 'a', parent: null, index: 3 },
      { layer: 'b', parent: null, index: 3 },
    ])
    expect(dropMoves(page, ['a'], { target: 'b', zone: 'before' })).toEqual([])
  })

  it('puts a layer only where the scene lets it sit', () => {
    const page = [
      layer('panel', 'panel', [layer('balloon', 'balloon', [layer('text', 'block')])]),
      layer('raster', 'raster'),
      layer('free', 'block'),
    ]
    expect(dropMoves(page, ['raster'], { target: 'balloon', zone: 'inside' })).toBeNull()
    expect(dropMoves(page, ['free'], { target: 'text', zone: 'inside' })).toBeNull()
    expect(dropMoves(page, ['free'], { target: 'balloon', zone: 'inside' })).toEqual([
      { layer: 'free', parent: 'balloon', index: 1 },
    ])
    expect(dropMoves(page, ['panel'], { target: 'balloon', zone: 'after' })).toBeNull()
  })
})

describe('layerRows', () => {
  it('lists panels, balloons, and texts in reading order, first panel at the top', () => {
    // The scene as western detection lays it out: rows top to bottom, left
    // to right across a row. Manga detection lays the same page out right
    // to left, and the rows follow that order just the same.
    const page = [
      layer('panel-1', 'panel', [
        layer('balloon-1', 'balloon', [layer('a', 'block'), layer('b', 'text')]),
        layer('balloon-2', 'balloon', [layer('c', 'block')]),
      ]),
      layer('panel-2', 'panel', [layer('balloon-3', 'balloon', [layer('d', 'block')])]),
    ]
    const rows = layerRows(page)
    expect(rows.map(({ placed }) => placed.layer.id)).toEqual([
      'panel-1',
      'balloon-1',
      'a',
      'b',
      'balloon-2',
      'c',
      'panel-2',
      'balloon-3',
      'd',
    ])
    expect(rows.map(({ depth }) => depth)).toEqual([0, 1, 2, 2, 1, 2, 0, 1, 2])
    // The numbers ascend down the list, as they do in Story and the PSD.
    const labels = numbering(page)
    expect(rows.map(({ placed }) => labels.get(placed.layer.id))).toEqual([
      '1',
      undefined,
      '1',
      '2',
      undefined,
      '3',
      '2',
      undefined,
      '4',
    ])
    expect(rows.at(-1)?.placed.ancestors.map((ancestor) => ancestor.id)).toEqual([
      'panel-2',
      'balloon-3',
    ])
  })
})

describe('removableLayers', () => {
  it('leaves what the scene refuses to delete: a lock on the layer, above it, or inside it', () => {
    const page = [
      layer('free', 'raster'),
      locked(layer('held', 'raster')),
      locked(layer('sfx', 'group', [layer('boom', 'raster')])),
      layer('art', 'group', [locked(layer('sketch', 'raster')), layer('flats', 'raster')]),
      layer('panel', 'group', [layer('inner', 'raster')]),
    ]
    const selected = ['free', 'held', 'boom', 'art', 'flats', 'panel', 'inner']
    expect(removableLayers(page, selected)).toEqual(['free', 'flats', 'panel'])
  })
})

describe('blockStatus', () => {
  const block = (source: string, translation?: string) =>
    ({
      source: { content: source ? [{ insert: source }] : [] },
      translation:
        translation === undefined
          ? null
          : { content: translation ? [{ insert: translation }] : [] },
    }) as unknown as BlockLayer

  it('derives pending, untranslated, doubtful and translated, with locked protected', () => {
    expect(blockStatus(block(''), false)).toBe('pending')
    expect(blockStatus(block('', 'Hola'), false)).toBe('translated')
    expect(blockStatus(block('Hola'), false)).toBe('untranslated')
    expect(blockStatus(block('Hola', 'hola'), false)).toBe('doubtful')
    expect(blockStatus(block('Hello', 'Hola'), false)).toBe('translated')
    expect(blockStatus(block('Hello', 'Hola'), true)).toBe('protected')
  })

  it('lets a stored approval win, even locked or copied from the source', () => {
    const approved = { ...block('Hello', 'Hello'), approved: true } as BlockLayer
    expect(blockStatus(approved, true)).toBe('approved')
    const emptied = { ...block('Hello', ''), approved: true } as BlockLayer
    expect(blockStatus(emptied, false)).toBe('untranslated')
  })

  it('shows a doubtful mark by hand over derived states, under approval', () => {
    const marked = { ...block('Hello', 'Hola'), doubtful: true } as BlockLayer
    expect(blockStatus(marked, false)).toBe('doubtful')
    expect(blockStatus(marked, true)).toBe('doubtful')
    const approved = { ...marked, approved: true } as BlockLayer
    expect(blockStatus(approved, false)).toBe('approved')
  })
})

describe('reviewIssues', () => {
  const block = (id: string, source: string, translation: string, approved = false) =>
    ({
      id,
      approved,
      source: { content: [{ insert: source }] },
      translation: { content: [{ insert: translation }] },
    }) as unknown as BlockLayer

  it('flags inconsistent, glossary and same-as-source, sparing approved', () => {
    const issues = reviewIssues(
      [
        block('a', 'Abe runs', 'Abe corre'),
        block('b', 'Abe runs', 'Abejorro corre'),
        block('c', 'TITAN', 'TITAN'),
        block('d', 'Abe runs', 'Otra cosa', true),
      ],
      [
        { source: 'Abe', target: 'Abejorro' },
        { source: 'TITAN', protected: true },
      ],
    )
    expect(issues.get('a' as never)).toEqual(['inconsistent', 'glossary'])
    expect(issues.get('b' as never)).toEqual(['inconsistent'])
    expect(issues.get('c' as never)).toEqual(['sameAsSource'])
    expect(issues.has('d' as never)).toBe(false)
  })

  it('flags a far longer translation, changed numbers and lost closing marks', () => {
    const issues = reviewIssues(
      [
        block(
          'a',
          'We have to go home right now and help her!',
          'Tenemos que salir de este lugar ahora mismo, antes de que sea demasiado tarde para todos nosotros',
        ),
        block('b', 'It is 007 and 2,5 here?', 'Es 7 y 2.5 aquí?'),
        block('c', 'Wait, I have 3...', 'Espera, yo tengo'),
        block('d', 'Yes!', '¡Sí, claro que sí, por supuesto que sí!'),
      ],
      [],
    )
    expect(issues.get('a' as never)).toEqual(['longTranslation', 'punctuation'])
    expect(issues.has('b' as never)).toBe(false)
    expect(issues.get('c' as never)).toEqual(['numberMismatch', 'punctuation'])
    expect(issues.has('d' as never)).toBe(false)
  })

  it('flags low OCR confidence and questioned words before translation', () => {
    const unsure = {
      ...block('a', "I'll kill you myself, CURSED SWORTE", ''),
      attributes: { ocr: { confidence: { mean: 0.62, lowWords: [] } } },
    } as unknown as BlockLayer
    const sure = {
      ...block('b', 'Hello world', ''),
      attributes: { ocr: { confidence: { mean: 0.97, lowWords: [] } } },
    } as unknown as BlockLayer
    const issues = reviewIssues([unsure, sure], [])
    expect(issues.get('a' as never)).toEqual(['ocrLow', 'ocrWord'])
    expect(issues.has('b' as never)).toBe(false)
  })
})

describe('numbering', () => {
  const page = () => [
    layer('panel-1', 'panel', [
      layer('balloon-1', 'balloon', [layer('a', 'block'), layer('b', 'text')]),
      layer('balloon-2', 'balloon', [layer('c', 'block')]),
      layer('direct', 'block'),
    ]),
    layer('panel-2', 'panel', [
      layer('panel-text', 'block'),
      layer('balloon-3', 'balloon', [layer('d', 'block')]),
    ]),
    layer('free-balloon', 'balloon', [layer('e', 'block')]),
    layer('loose', 'block'),
    layer('group', 'group', [layer('grouped', 'block')]),
  ]

  it('numbers panels and texts apart, balloons carrying no number', () => {
    expect(Object.fromEntries(numbering(page()))).toEqual({
      'panel-1': '1',
      a: '1',
      b: '2',
      c: '3',
      direct: '4',
      'panel-2': '2',
      'panel-text': '5',
      d: '6',
      e: '7',
      loose: '8',
      grouped: '9',
    })
  })

  it('renumbers what stays when a subtree is removed', () => {
    const withoutPanel = page().slice(1)
    expect(Object.fromEntries(numbering(withoutPanel))).toMatchObject({
      'panel-2': '1',
      'panel-text': '1',
      d: '2',
    })

    const [panel, ...rest] = page()
    const withoutBalloon = [{ ...panel!, children: (panel!.children ?? []).slice(1) }, ...rest]
    expect(Object.fromEntries(numbering(withoutBalloon))).toMatchObject({
      c: '1',
      direct: '2',
    })
    expect(numbering(withoutBalloon).has('a' as never)).toBe(false)
    expect(numbering(page()).has('balloon-1' as never)).toBe(false)
  })
})

describe('layerActions', () => {
  const hidden = (layer: Layer): Layer => ({ ...layer, visible: false })

  it('leaves out what a lock would make the scene refuse the whole edit for', () => {
    const page = [
      locked(layer('panel', 'panel', [locked(layer('held', 'block')), layer('inner', 'block')])),
      layer('balloon', 'balloon', [layer('said', 'block'), hidden(layer('aside', 'block'))]),
    ]
    expect(layerActions(page, ['held', 'inner'])).toEqual({
      blocks: [],
      show: [],
      hide: ['held', 'inner'],
      lock: [],
      unlock: [],
      remove: [],
    })
    expect(layerActions(page, ['aside', 'said', 'balloon', 'inner', 'held', 'panel'])).toEqual({
      blocks: ['said', 'aside'],
      show: ['aside'],
      hide: ['panel', 'balloon'],
      lock: ['balloon'],
      unlock: ['panel', 'held'],
      remove: ['balloon'],
    })
  })
})

describe('translucentBlocks', () => {
  it('names visible blocks under full opacity, their containers included', () => {
    const page = [
      { ...layer('panel', 'panel', [layer('a', 'block')]), opacity: 0.5 },
      { ...layer('b', 'block'), opacity: 0.3 },
      layer('c', 'block'),
      { ...layer('d', 'block'), opacity: 0.2, visible: false },
    ]
    expect(translucentBlocks(page)).toEqual([
      { id: 'a', number: '1', opacity: 0.5 },
      { id: 'b', number: '2', opacity: 0.3 },
    ])
  })
})
