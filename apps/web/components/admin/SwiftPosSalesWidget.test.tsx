import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { SwiftPosSalesWidget } from '@/components/admin/SwiftPosSalesWidget'
import type { SwiftPosSalesSummaryView } from '@/lib/swiftpos-sales-summary'

function view(overrides: Partial<SwiftPosSalesSummaryView> = {}): SwiftPosSalesSummaryView {
  return {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    timezone: 'UTC',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    fetchedAt: '2026-12-15T01:05:00.000Z',
    cached: false,
    refreshMinutes: 5,
    rows: [
      {
        key: '1',
        label: 'MAIN BAR',
        gross: 600,
        net: 521.74,
        gst: 78.26,
        receipts: 12,
        qty: 20,
        avg: 50,
      },
      {
        key: '2',
        label: 'UPSTAIRS',
        gross: 400,
        net: 347.83,
        gst: 52.17,
        receipts: 8,
        qty: 10,
        avg: 50,
      },
    ],
    totals: {
      gross: 5000,
      net: 4347.83,
      gst: 652.17,
      receipts: 100,
      qty: 120,
      avg: 50,
    },
    locationOptions: [
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'UPSTAIRS' },
    ],
    truncated: false,
    partial: false,
    complete: true,
    ...overrides,
  }
}

function renderOk(
  overrides: Partial<SwiftPosSalesSummaryView> = {},
  props: Partial<ComponentProps<typeof SwiftPosSalesWidget>> = {},
) {
  return render(
    <SwiftPosSalesWidget
      result={{ status: 'OK', view: view(overrides) }}
      lastUpdatedAt={new Date(2026, 11, 15, 1, 5).getTime()}
      {...props}
    />,
  )
}

describe('SwiftPosSalesWidget — OK state', () => {
  it('renders totals, location rows, trading day, status and LAST UPDATED', () => {
    renderOk()

    expect(screen.getByText('SALES TODAY — BY LOCATION')).toBeTruthy()
    expect(screen.getByText('TRADING DAY 2026-12-15 · 06:00–06:00')).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 01:05')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)
    expect(screen.getAllByText('UPSTAIRS').length).toBeGreaterThan(0)
    // All-locations totals use the vendor totals, not the row sum.
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('$4347.83')).toBeTruthy()
    expect(screen.getByText(/\$600\.00 gross/)).toBeTruthy()
    expect(screen.getByText(/\$400\.00 gross/)).toBeTruthy()
  })

  it('keeps a saved location filter visible and clearable when cached location options are missing', () => {
    const onChange = vi.fn()
    renderOk({ locationOptions: [] }, { selectedLocations: ['2'], onLocationsChange: onChange })

    expect(screen.getByRole('button', { name: 'ALL' })).toBeTruthy()
    const savedChip = screen.getByRole('button', { name: 'LOCATION 2' })
    expect(savedChip.getAttribute('aria-pressed')).toBe('true')
    // The saved selection still filters rows and sums from the selected rows.
    expect(screen.queryByText(/\$600\.00/)).toBeNull()
    expect(screen.getAllByText(/\$400\.00/).length).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('toggles location chips through onLocationsChange', () => {
    const onChange = vi.fn()
    renderOk({}, { selectedLocations: [], onLocationsChange: onChange })

    fireEvent.click(screen.getByRole('button', { name: 'UPSTAIRS' }))
    expect(onChange).toHaveBeenLastCalledWith(['2'])

    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('filters client-side and recomputes totals from selected rows only', () => {
    const onChange = vi.fn()
    renderOk({}, { selectedLocations: ['2'], onLocationsChange: onChange })

    // The MAIN BAR row is filtered out (its chip stays available).
    expect(screen.queryByText(/\$600\.00/)).toBeNull()
    expect(screen.getAllByText(/\$400\.00/).length).toBe(2)
    // Differs from the vendor all-locations total ($5000.00).
    expect(screen.queryByText('$5000.00')).toBeNull()
    expect(screen.getAllByText('UPSTAIRS').length).toBe(2)

    const chip = screen.getByRole('button', { name: 'UPSTAIRS' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(chip)
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('shows empty state when there are no sales', () => {
    renderOk({
      rows: [],
      totals: { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0, avg: null },
    })
    expect(screen.getByText('NO SALES RECORDED FOR THIS TRADING DAY.')).toBeTruthy()
  })

  it('shows TRUNCATED and keeps the vendor totals for all locations', () => {
    renderOk({ truncated: true, complete: false })
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText(/THE ALL-LOCATION TOTALS ARE FROM THE POS/)).toBeTruthy()
    expect(screen.getByText('$5000.00')).toBeTruthy()
  })

  it('warns that a filtered subset is summed from visible rows when truncated', () => {
    renderOk({ truncated: true, complete: false }, { selectedLocations: ['1'] })
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText('SELECTED LOCATION TOTALS ARE SUMMED FROM THE VISIBLE ROWS ONLY.')).toBeTruthy()
    expect(screen.getAllByText(/\$600\.00/).length).toBe(2)
    expect(screen.queryByText(/\$400\.00/)).toBeNull()
    expect(screen.queryByText('$5000.00')).toBeNull()
  })

  it('shows PARTIAL when totals may be incomplete', () => {
    renderOk({ partial: true, complete: false })
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText('PARTIAL — TOTALS MAY BE INCOMPLETE.')).toBeTruthy()
  })

  it('labels truncated + partial totals as incomplete rather than claiming POS totals', () => {
    renderOk({ truncated: true, partial: true, complete: false })
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText(/DID NOT RETURN FULL TOTALS/)).toBeTruthy()
    expect(screen.queryByText(/ALL-LOCATION TOTALS ARE FROM THE POS/)).toBeNull()
  })

  it('keeps the last good data and shows a refresh-failed warning after a later error', () => {
    renderOk({}, { error: 'HTTP 502' })
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)
    expect(screen.getByText('REFRESH FAILED — SHOWING 01:05 DATA')).toBeTruthy()
  })
})

describe('SwiftPosSalesWidget — non-OK states', () => {
  it('shows LOADING before the first response', () => {
    render(<SwiftPosSalesWidget result={null} />)
    expect(screen.getByText('LOADING')).toBeTruthy()
  })

  it('shows an error panel when the first load fails', () => {
    render(<SwiftPosSalesWidget result={null} error="COULD NOT REACH THE SERVER" />)
    expect(screen.getByText(/COULD NOT LOAD SWIFT POS SALES/)).toBeTruthy()
  })

  it('renders SELECT_VENUE, NOT_CONFIGURED, AUTH_FAILED and ERROR results', () => {
    const { rerender } = render(
      <SwiftPosSalesWidget result={{ status: 'SELECT_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' }} />,
    )
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()

    rerender(
      <SwiftPosSalesWidget
        result={{ status: 'NOT_CONFIGURED', message: 'SWIFT POS NOT CONNECTED' }}
      />,
    )
    expect(screen.getByText(/SWIFT POS NOT CONNECTED/)).toBeTruthy()
    expect(screen.getByText('SETTINGS → SWIFT POS')).toBeTruthy()

    rerender(
      <SwiftPosSalesWidget
        result={{ status: 'AUTH_FAILED', message: 'NOT A SWIFTDOSNET ENDPOINT', authFailed: false }}
      />,
    )
    expect(screen.getByText('NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy()

    rerender(
      <SwiftPosSalesWidget
        result={{ status: 'ERROR', message: 'COULD NOT REACH SWIFTDOSNET' }}
      />,
    )
    const panel = screen.getByText(/COULD NOT LOAD SWIFT POS SALES/).closest('div')
    expect(panel).toBeTruthy()
    expect(within(panel as HTMLElement).getByText(/COULD NOT REACH SWIFTDOSNET/)).toBeTruthy()
  })

  it('renders NO_ACCESS without any sales content', () => {
    render(<SwiftPosSalesWidget result={{ status: 'NO_ACCESS' }} />)
    expect(screen.getByText('NO ACCESS TO SWIFT POS SALES.')).toBeTruthy()
  })
})
