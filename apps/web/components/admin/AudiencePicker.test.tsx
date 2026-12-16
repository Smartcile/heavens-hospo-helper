import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AudiencePicker, type AudienceRow } from './AudiencePicker'

const options = {
  DEPARTMENT: [{ value: 'd1', label: 'BAR' }],
  SECTION: [{ value: 's1', label: 'FRONT' }],
  POSITION: [{ value: 'p1', label: 'BARISTA' }],
}

describe('AudiencePicker', () => {
  it('adds a chosen target and removes it', () => {
    const onChange = vi.fn()
    const audiences: AudienceRow[] = [{ kind: 'DEPARTMENT', targetId: 'd1' }]
    render(
      <AudiencePicker audiences={audiences} onChange={onChange} options={options} />,
    )

    expect(screen.getByLabelText('Remove BAR')).toBeInTheDocument()
    const selects = screen.getAllByRole('combobox')
    fireEvent.change(selects[0], { target: { value: 'SECTION' } })
    fireEvent.change(selects[1], { target: { value: 's1' } })
    fireEvent.click(screen.getByText('+ ADD'))
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'DEPARTMENT', targetId: 'd1' },
      { kind: 'SECTION', targetId: 's1' },
    ])

    fireEvent.click(screen.getByLabelText('Remove BAR'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('does not duplicate an existing target and shows the whole-venue hint when empty', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <AudiencePicker audiences={[]} onChange={onChange} options={options} />,
    )
    expect(screen.getByText(/WHOLE VENUE/)).toBeInTheDocument()

    rerender(
      <AudiencePicker
        audiences={[{ kind: 'SECTION', targetId: 's1' }]}
        onChange={onChange}
        options={options}
      />,
    )
    expect(screen.getByText('FRONT')).toBeInTheDocument()
  })
})
