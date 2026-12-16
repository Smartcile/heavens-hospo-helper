import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { AvailabilityPresetEditor } from '@/components/admin/AvailabilityPresetEditor'
import {
  DEFAULT_AVAILABILITY_PRESET_SECTIONS,
  type AvailabilityPresetSection,
} from '@/lib/availability'

function defaults(): AvailabilityPresetSection[] {
  return DEFAULT_AVAILABILITY_PRESET_SECTIONS.map((section) => ({
    ...section,
    presets: section.presets.map((p) => ({ ...p })),
  }))
}

function renderEditor(value: AvailabilityPresetSection[] = defaults()) {
  const onChange = vi.fn()
  render(<AvailabilityPresetEditor value={value} onChange={onChange} />)
  return { onChange }
}

afterEach(() => { vi.restoreAllMocks() })

describe('AvailabilityPresetEditor', () => {
  it('renders the sections, presets, audiences and a live preview', () => {
    renderEditor()

    expect(screen.getByText('QUICK PICK PRESETS')).toBeDefined()
    expect(screen.getByText('LIVE PREVIEW')).toBeDefined()
    expect(screen.getByText('QUICK PICKS')).toBeDefined()
    expect(screen.getAllByText('BOTH').length).toBeGreaterThan(0)
    expect(screen.getByText('MORNING')).toBeDefined()
    expect(screen.getByText('07:00–12:00')).toBeDefined()
    expect(screen.getByText('3/20 PRESETS · 1/12 SECTIONS')).toBeDefined()
  })

  it('renames a section', () => {
    const { onChange } = renderEditor()

    fireEvent.change(screen.getByLabelText('Section name'), { target: { value: 'STANDARD DAY' } })

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0][0].name).toBe('STANDARD DAY')
  })

  it('changes a section audience', () => {
    const { onChange } = renderEditor()

    fireEvent.change(screen.getByLabelText('Section audience'), { target: { value: 'WORKER' } })

    expect(onChange.mock.calls[0][0][0].audience).toBe('WORKER')
  })

  it('adds a section and reorders sections', () => {
    const { onChange } = renderEditor()

    fireEvent.click(screen.getByRole('button', { name: '+ ADD SECTION' }))
    const added = onChange.mock.calls[0][0]
    expect(added).toHaveLength(2)
    expect(added[1]).toMatchObject({ name: 'SECTION 2', audience: 'BOTH', presets: [], sortOrder: 1 })

    const two: AvailabilityPresetSection[] = [
      { id: 'a', name: 'A', sortOrder: 0, audience: 'BOTH', presets: [] },
      { id: 'b', name: 'B', sortOrder: 1, audience: 'BOTH', presets: [] },
    ]
    const view = render(<AvailabilityPresetEditor value={two} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move section A down' }))

    const moved = onChange.mock.calls[1][0]
    expect(moved.map((s: AvailabilityPresetSection) => s.id)).toEqual(['b', 'a'])
    expect(moved.map((s: AvailabilityPresetSection) => s.sortOrder)).toEqual([0, 1])
    view.unmount()
  })

  it('adds a preset to a section', () => {
    const { onChange } = renderEditor()

    fireEvent.click(screen.getByRole('button', { name: '+ ADD PRESET' }))

    const presets = onChange.mock.calls[0][0][0].presets
    expect(presets).toHaveLength(4)
    expect(presets[3]).toMatchObject({ label: 'PRESET 4', startTime: '09:00', endTime: '17:00' })
  })

  it('removes a preset and reorders the remaining ones', () => {
    const { onChange } = renderEditor()

    fireEvent.click(screen.getByRole('button', { name: 'Remove preset MORNING' }))
    expect(onChange.mock.calls[0][0][0].presets.map((p: { key: string }) => p.key))
      .toEqual(['AFTERNOON', 'EVENING'])

    fireEvent.click(screen.getByRole('button', { name: 'Move preset EVENING up' }))
    expect(onChange.mock.calls[1][0][0].presets.map((p: { key: string }) => p.key))
      .toEqual(['MORNING', 'EVENING', 'AFTERNOON'])
  })

  it('keeps start before end when a time is changed', () => {
    const { onChange } = renderEditor()

    const starts = screen.getAllByLabelText('Preset start')
    fireEvent.change(starts[0], { target: { value: '18:00' } })
    expect(onChange.mock.calls[0][0][0].presets[0]).toMatchObject({ startTime: '18:00', endTime: '18:15' })

    const ends = screen.getAllByLabelText('Preset end')
    fireEvent.change(ends[0], { target: { value: '06:00' } })
    expect(onChange.mock.calls[1][0][0].presets[0]).toMatchObject({ startTime: '05:45', endTime: '06:00' })
  })

  it('deletes a section after confirmation', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { onChange } = renderEditor()

    fireEvent.click(screen.getByRole('button', { name: 'Delete section QUICK PICKS' }))

    expect(onChange).toHaveBeenCalledWith([])
  })

  it('does not delete a section when the confirmation is cancelled', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { onChange } = renderEditor()

    fireEvent.click(screen.getByRole('button', { name: 'Delete section QUICK PICKS' }))

    expect(onChange).not.toHaveBeenCalled()
  })

  it('resets to the defaults after confirmation', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { onChange } = renderEditor([
      { id: 'custom', name: 'CUSTOM', sortOrder: 0, audience: 'ADMIN', presets: [] },
    ])

    fireEvent.click(screen.getByRole('button', { name: 'RESET TO DEFAULTS' }))

    expect(onChange).toHaveBeenCalledWith(DEFAULT_AVAILABILITY_PRESET_SECTIONS)
  })
})
