import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { VisibleLabelsPreferences } from '@/components/preferences/SettingsPage'
import { useKoharuStore } from '@/lib/store'

describe('visible labels settings', () => {
  it('starts with groups collapsed, no preview, and search reveals a compact row', () => {
    render(<VisibleLabelsPreferences />)
    expect(screen.queryByText('Preview')).toBeNull()
    expect(screen.getByRole('button', { name: /Block status/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(screen.queryByText('Doubtful')).toBeNull()

    fireEvent.change(screen.getByLabelText('Search labels'), {
      target: { value: 'much longer' },
    })
    expect(screen.getByText('Much longer translation')).toBeTruthy()
    expect(screen.getByLabelText(/far longer than the source/)).toBeTruthy()
    expect(screen.queryByText('Block status')).toBeNull()
  })

  it('expands a group and toggles a label from its compact row', () => {
    render(<VisibleLabelsPreferences />)
    fireEvent.click(screen.getByRole('button', { name: /Review warnings/ }))
    const toggle = screen.getByLabelText('Show the Much longer translation label')
    fireEvent.click(toggle)
    expect(useKoharuStore.getState().hiddenLabels).toContain('issue.longTranslation')
  })
})
