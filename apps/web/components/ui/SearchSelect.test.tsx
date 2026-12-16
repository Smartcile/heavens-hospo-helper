import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { SearchSelect } from '@/components/ui/SearchSelect'

const options = [
  { value: 'a', label: 'ALPHA' },
  { value: 'b', label: 'BETA' },
]
const groups = [
  { label: 'INGREDIENTS', options: [{ value: 'i1', label: 'FLOUR' }] },
  { label: 'SUB-RECIPES', options: [{ value: 'r1', label: 'SAUCE' }] },
]

describe('SearchSelect', () => {
  it('shows the selected label', () => {
    const { getByDisplayValue } = render(<SearchSelect options={options} value="a" onChange={() => {}} />)
    expect(getByDisplayValue('ALPHA')).toBeTruthy()
  })

  it('opens and lists options on focus', () => {
    const { getByPlaceholderText, getByText } = render(<SearchSelect options={options} value="" onChange={() => {}} placeholder="SEARCH" />)
    fireEvent.focus(getByPlaceholderText('SEARCH'))
    expect(getByText('ALPHA')).toBeTruthy()
    expect(getByText('BETA')).toBeTruthy()
  })

  it('filters by query', () => {
    const { getByPlaceholderText, getByText, queryByText } = render(<SearchSelect options={options} value="" onChange={() => {}} placeholder="SEARCH" />)
    const input = getByPlaceholderText('SEARCH')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'bet' } })
    expect(getByText('BETA')).toBeTruthy()
    expect(queryByText('ALPHA')).toBeNull()
  })

  it('fires onChange when an option is picked', () => {
    const onChange = vi.fn()
    const { getByPlaceholderText, getByText } = render(<SearchSelect options={options} value="" onChange={onChange} placeholder="SEARCH" />)
    fireEvent.focus(getByPlaceholderText('SEARCH'))
    fireEvent.click(getByText('ALPHA'))
    expect(onChange).toHaveBeenCalledWith('a')
  })

  it('renders group headers when using groups', () => {
    const { getByPlaceholderText, getByText } = render(<SearchSelect groups={groups} value="" onChange={() => {}} placeholder="SEARCH" />)
    fireEvent.focus(getByPlaceholderText('SEARCH'))
    expect(getByText('INGREDIENTS')).toBeTruthy()
    expect(getByText('SUB-RECIPES')).toBeTruthy()
    expect(getByText('FLOUR')).toBeTruthy()
  })

  it('keeps a group header when only a later option in the group matches', () => {
    const multi = [
      {
        label: 'BAR',
        options: [
          { value: 'b1', label: 'GLASSES' },
          { value: 'b2', label: 'DISHWASHER' },
        ],
      },
      { label: 'KITCHEN', options: [{ value: 'k1', label: 'OVEN' }] },
    ]
    const { getByPlaceholderText, getByText, queryByText } = render(
      <SearchSelect groups={multi} value="" onChange={() => {}} placeholder="SEARCH" />,
    )
    const input = getByPlaceholderText('SEARCH')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'dish' } })
    expect(getByText('DISHWASHER')).toBeTruthy()
    expect(getByText('BAR')).toBeTruthy()
    expect(queryByText('GLASSES')).toBeNull()
    expect(queryByText('KITCHEN')).toBeNull()
  })

  it('renders each group header once', () => {
    const multi = [
      {
        label: 'BAR',
        options: [
          { value: 'b1', label: 'GLASSES' },
          { value: 'b2', label: 'DISHWASHER' },
        ],
      },
    ]
    const { getByPlaceholderText, getAllByText } = render(
      <SearchSelect groups={multi} value="" onChange={() => {}} placeholder="SEARCH" />,
    )
    fireEvent.focus(getByPlaceholderText('SEARCH'))
    expect(getAllByText('BAR')).toHaveLength(1)
  })

  it('does not open when disabled', () => {
    const { getByPlaceholderText, queryByText } = render(
      <SearchSelect options={options} value="" onChange={() => {}} placeholder="SEARCH" disabled />,
    )
    fireEvent.focus(getByPlaceholderText('SEARCH'))
    expect(queryByText('ALPHA')).toBeNull()
  })

  it('clears the value via the × button', () => {
    const onChange = vi.fn()
    const { getByText } = render(<SearchSelect options={options} value="a" onChange={onChange} />)
    fireEvent.click(getByText('×'))
    expect(onChange).toHaveBeenCalledWith('')
  })

  it('exposes combobox / listbox / option roles and aria-expanded', () => {
    const { getByLabelText, getByRole, queryByRole } = render(
      <SearchSelect options={options} value="a" onChange={() => {}} label="PICK ONE" />,
    )
    const input = getByLabelText('PICK ONE')
    expect(input.getAttribute('role')).toBe('combobox')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(queryByRole('listbox')).toBeNull()

    fireEvent.focus(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    const listbox = getByRole('listbox')
    expect(input.getAttribute('aria-controls')).toBe(listbox.id)
    const opts = getByRole('listbox').querySelectorAll('[role="option"]')
    expect(opts).toHaveLength(2)
    expect(opts[0].getAttribute('aria-selected')).toBe('true')
    expect(opts[1].getAttribute('aria-selected')).toBe('false')
    expect(opts[0].getAttribute('tabindex')).toBe('-1')
    expect(input.getAttribute('aria-activedescendant')).toBe(opts[0].id)
  })

  it('renders a visible label associated via getByLabelText and accepts aria-label', () => {
    const first = render(<SearchSelect options={options} value="" onChange={() => {}} label="YIELD UNIT" />)
    expect(first.getByLabelText('YIELD UNIT')).toBeTruthy()

    const second = render(<SearchSelect options={options} value="" onChange={() => {}} aria-label="INGREDIENT PICKER" />)
    expect(second.getByLabelText('INGREDIENT PICKER')).toBeTruthy()
  })

  it('navigates with ArrowDown / ArrowUp and selects with Enter', () => {
    const onChange = vi.fn()
    const { getByLabelText, queryByRole } = render(
      <SearchSelect options={options} value="" onChange={onChange} aria-label="PICK" />,
    )
    const input = getByLabelText('PICK')
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('b')
    expect(queryByRole('listbox')).toBeNull()
  })

  it('supports Home and End keys', () => {
    const onChange = vi.fn()
    const { getByLabelText } = render(
      <SearchSelect options={options} value="" onChange={onChange} aria-label="PICK" />,
    )
    const input = getByLabelText('PICK')
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'End' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('b')
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Home' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('a')
  })

  it('closes on Escape and Tab without selecting', () => {
    const onChange = vi.fn()
    const { getByLabelText, queryByRole } = render(
      <SearchSelect options={options} value="" onChange={onChange} aria-label="PICK" />,
    )
    const input = getByLabelText('PICK')
    fireEvent.focus(input)
    expect(queryByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(queryByRole('listbox')).toBeNull()

    fireEvent.focus(input)
    expect(queryByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(queryByRole('listbox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('gives the clear button type=button and an accessible name', () => {
    const onChange = vi.fn()
    const { getByRole } = render(<SearchSelect options={options} value="a" onChange={onChange} />)
    const clear = getByRole('button', { name: 'CLEAR' })
    expect(clear.getAttribute('type')).toBe('button')
    fireEvent.click(clear)
    expect(onChange).toHaveBeenCalledWith('')
  })

  it('stays inert when disabled (no dropdown and no clear button)', () => {
    const { getByLabelText, queryByRole } = render(
      <SearchSelect options={options} value="a" onChange={() => {}} aria-label="PICK" disabled />,
    )
    const input = getByLabelText('PICK')
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(queryByRole('listbox')).toBeNull()
    expect(queryByRole('button', { name: 'CLEAR' })).toBeNull()
  })
})
