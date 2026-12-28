import { describe, expect, it } from 'vitest'

import { readerDirection, spreadingPages, wheelTurn } from '@/lib/reader'

describe('reader direction', () => {
  it('follows Etapas when nothing else says, western by default', () => {
    expect(readerDirection(undefined, null, undefined)).toBe('ltr')
    expect(readerDirection(undefined, null, 'western')).toBe('ltr')
    expect(readerDirection(undefined, null, 'manga')).toBe('rtl')
  })

  it('lets a saved choice and then the chapter win', () => {
    expect(readerDirection(undefined, 'rtl', 'western')).toBe('rtl')
    expect(readerDirection('ltr', 'rtl', 'manga')).toBe('ltr')
    expect(readerDirection('vertical', 'rtl', 'manga')).toBe('ltr')
  })
})

describe('reader wheel', () => {
  it('advances a western comic on two fingers down and a manga on two fingers up', () => {
    expect(wheelTurn(-120, 'ltr')).toBe(1)
    expect(wheelTurn(120, 'ltr')).toBe(-1)
    expect(wheelTurn(120, 'rtl')).toBe(1)
    expect(wheelTurn(-120, 'rtl')).toBe(-1)
  })
})

describe('reader pages', () => {
  it('follows orientation only in Automática, keeping a strip single', () => {
    expect(spreadingPages('auto', true, false)).toBe(true)
    expect(spreadingPages('auto', false, false)).toBe(false)
    expect(spreadingPages('auto', true, true)).toBe(false)
    expect(spreadingPages('one', true, false)).toBe(false)
    expect(spreadingPages('double', false, false)).toBe(true)
  })
})
