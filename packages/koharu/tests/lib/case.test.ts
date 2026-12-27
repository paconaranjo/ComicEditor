import { describe, expect, it } from 'vitest'

import { recase, recaseSpans } from '@/lib/case'

describe('recasing western lettering', () => {
  it('shouts and sentences whole, past opening marks', () => {
    expect(recase('¡Maldecido demonio! ¿Prueba la espada?', 'uppercase')).toBe(
      '¡MALDECIDO DEMONIO! ¿PRUEBA LA ESPADA?',
    )
    expect(recase('¡MALDECIDO DEMONIO! ¿PRUEBA LA ESPADA? SÍ.', 'sentence')).toBe(
      '¡Maldecido demonio! ¿Prueba la espada? Sí.',
    )
  })

  it("keeps the glossary's own writing either way", () => {
    const glossary = [
      { source: 'McRae', target: 'McRae' },
      { source: 'TITAN', protected: true },
    ]
    expect(recase('McRae y TITAN vienen', 'uppercase', glossary)).toBe('McRae Y TITAN VIENEN')
    expect(recase('MCRAE Y TITAN VIENEN', 'sentence', glossary)).toBe('McRae y TITAN vienen')
  })

  it('carries the sentence across spans and keeps their marks', () => {
    expect(
      recaseSpans(
        [
          { insert: '¡MALDECIDO ', attributes: { weight: 700 } },
          { insert: 'DEMONIO! VEN.', ruby: 'x' },
        ],
        'sentence',
      ),
    ).toEqual([
      { insert: '¡Maldecido ', attributes: { weight: 700 } },
      { insert: 'demonio! Ven.', ruby: 'x' },
    ])
  })
})
