import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AreaComponentPicker } from './AreaComponentPicker'

const ROOMS = [
  { id: 'main', name: 'MAIN DINING', components: [] },
  { id: 'bar', name: 'BAR', components: [], shared: true },
  { id: 'old', name: 'OLD ROOM', components: [], isActive: false },
  { id: 'restaurant', name: 'RESTAURANT', components: [{ id: 'bar' }] },
]

describe('AreaComponentPicker', () => {
  it('offers plain rooms, marks shared and inactive ones, and excludes self/combinations', () => {
    const onChange = vi.fn()
    render(<AreaComponentPicker rooms={ROOMS} selected={[]} onChange={onChange} selfId="main" />)

    expect(screen.getByLabelText('Combine with BAR')).toBeTruthy()
    expect(screen.getByText('SHARED')).toBeTruthy()
    expect((screen.getByLabelText('Combine with OLD ROOM') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText('INACTIVE')).toBeTruthy()
    expect(screen.queryByLabelText('Combine with MAIN DINING')).toBeNull()
    expect(screen.queryByLabelText('Combine with RESTAURANT')).toBeNull()
    expect(screen.getByText('0 SELECTED')).toBeTruthy()
  })

  it('shows the empty state when nothing can be offered', () => {
    render(
      <AreaComponentPicker
        rooms={[{ id: 'main', name: 'MAIN DINING', components: [] }]}
        selected={[]}
        onChange={vi.fn()}
        selfId="main"
      />,
    )
    expect(screen.getByText('NO OTHER ROOMS AVAILABLE — ADD PLAIN ROOMS FIRST.')).toBeTruthy()
  })

  it('keeps a selected inactive room untickable until it is removed', () => {
    const onChange = vi.fn()
    render(
      <AreaComponentPicker rooms={ROOMS} selected={['old', 'bar']} onChange={onChange} selfId="main" />,
    )
    const old = screen.getByLabelText('Combine with OLD ROOM') as HTMLInputElement
    expect(old.checked).toBe(true)
    expect(old.disabled).toBe(false)
    fireEvent.click(old)
    expect(onChange).toHaveBeenCalledWith(['bar'])
  })

  it('renders a selected but unavailable room as an explicitly removable row', () => {
    const onChange = vi.fn()
    render(
      <AreaComponentPicker
        rooms={ROOMS}
        selected={['bar', 'gone']}
        onChange={onChange}
        selfId="main"
        selectedLabels={{ gone: 'OLD TERRACE' }}
      />,
    )
    expect(screen.getByText('OLD TERRACE')).toBeTruthy()
    expect(screen.getByText('UNAVAILABLE')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Remove OLD TERRACE'))
    expect(onChange).toHaveBeenCalledWith(['bar'])
  })

  it('warns that a combination needs two rooms', () => {
    render(<AreaComponentPicker rooms={ROOMS} selected={['bar']} onChange={vi.fn()} selfId="main" />)
    expect(screen.getByText('NEEDS 2+ ROOMS')).toBeTruthy()
  })
})
