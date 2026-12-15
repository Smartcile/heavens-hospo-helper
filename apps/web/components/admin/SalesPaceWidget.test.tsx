import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SalesPaceWidget } from '@/components/admin/SalesPaceWidget'
import type { SalesPacePayload } from '@/lib/sales-pace'
import type { SwiftPosSalesSummaryView } from '@/lib/swiftpos-sales-summary'

function pace(overrides: Partial<SalesPacePayload> = {}): SalesPacePayload {
  return {
    hourly: [
      { key: '9', label: '09', gross: 100, net: 86.96, gst: 13.04, receipts: 2, qty: 3, avg: 50 },
      { key: '12', label: '12', gross: 300, net: 260.87, gst: 39.13, receipts: 6, qty: 9, avg: 50 },
    ],
    hourTruncated: false,
    hourPartial: false,
    hourOk: true,
    locationPartial: false,
    currentHour: 12,
    nowClock: '12:00',
    elapsedFraction: 0.5,
    tradingDayStart: '06:00',
    budgetAccess: true,
    budget: { date: '2026-12-15', amount: 8000 },
    ...overrides,
  }
}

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
    rows: [],
    totals: {
      gross: 5000,
      net: 4347.83,
      gst: 652.17,
      receipts: 100,
      qty: 120,
      avg: 50,
    },
    locationOptions: [],
    truncated: false,
    partial: false,
    complete: true,
    pace: pace(),
    ...overrides,
  }
}

function renderOk(
  overrides: Partial<SwiftPosSalesSummaryView> = {},
  props: Partial<ComponentProps<typeof SalesPaceWidget>> = {},
) {
  return render(
    <SalesPaceWidget
      result={{ status: 'OK', view: view(overrides) }}
      lastUpdatedAt={new Date(2026, 11, 15, 1, 5).getTime()}
      {...props}
    />,
  )
}

describe('SalesPaceWidget — OK state', () => {
  it('renders totals, budget pace, assumption, status and LAST UPDATED', () => {
    renderOk()

    expect(screen.getByText('SALES VS BUDGET')).toBeTruthy()
    expect(screen.getByText('TRADING DAY 2026-12-15 · 06:00–06:00')).toBeTruthy()
    expect(screen.getByText(/LINEAR PACE — ASSUMES EVEN SALES/)).toBeTruthy()
    expect(screen.getByText(/50% ELAPSED AS OF 12:00/)).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 01:05')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('$4347.83')).toBeTruthy()
    expect(screen.getByText('100')).toBeTruthy()
    expect(screen.getByText('$50.00')).toBeTruthy()

    expect(screen.getByText('BUDGET')).toBeTruthy()
    expect(screen.getByText('$8000.00')).toBeTruthy()
    expect(screen.getByText('EXPECTED TO DATE')).toBeTruthy()
    expect(screen.getByText('$4000.00')).toBeTruthy()
    expect(screen.getByText('AHEAD')).toBeTruthy()
    expect(screen.getByText('+$1000.00 (+25.0%)')).toBeTruthy()
    expect(screen.getByText('62.5%')).toBeTruthy()
  })

  it('renders the 24-hour series with the current hour highlighted', () => {
    const { container } = renderOk()
    const bars = Array.from(container.querySelectorAll('rect[data-hour]'))
    expect(bars).toHaveLength(24)
    const current = container.querySelector('rect[data-current="true"]')
    expect(current?.getAttribute('data-hour')).toBe('12')
    expect(container.querySelectorAll('rect[data-current="true"]')).toHaveLength(1)
    expect(screen.getByText('NOW 12:00')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'HOURLY SALES' })).toBeTruthy()
  })

  it('shows BEHIND and ON TRACK pace states', () => {
    const { rerender } = renderOk({
      pace: pace({ budget: { date: '2026-12-15', amount: 12000 } }),
    })
    expect(screen.getByText('BEHIND')).toBeTruthy()
    expect(screen.getByText('-$1000.00 (-16.7%)')).toBeTruthy()

    rerender(
      <SalesPaceWidget
        result={{
          status: 'OK',
          view: view({ pace: pace({ budget: { date: '2026-12-15', amount: 10000 } }) }),
        }}
      />,
    )
    expect(screen.getByText('ON TRACK')).toBeTruthy()
    expect(screen.getByText('$0.00 (0.0%)')).toBeTruthy()
  })

  it('handles a zero budget day without percentages', () => {
    renderOk({ pace: pace({ budget: { date: '2026-12-15', amount: 0 } }) })
    expect(screen.getByText('ZERO BUDGET')).toBeTruthy()
    expect(screen.getByText('ZERO BUDGET FOR THIS DAY — NO PACE TO COMPARE.')).toBeTruthy()
    expect(screen.queryByText(/AHEAD|BEHIND|ON TRACK/)).toBeNull()
  })

  it('shows NO BUDGET SET when the day has no budget row', () => {
    renderOk({ pace: pace({ budget: null, budgetAccess: true }) })
    expect(screen.getByText('NO BUDGET SET FOR 2026-12-15.')).toBeTruthy()
    expect(screen.queryByText('AHEAD')).toBeNull()
    expect(screen.queryByText('EXPECTED TO DATE')).toBeNull()
  })

  it('shows NO BUDGET ACCESS when the budget permission is missing', () => {
    renderOk({ pace: pace({ budget: null, budgetAccess: false }) })
    expect(screen.getByText('NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.')).toBeTruthy()
    expect(screen.queryByText('$8000.00')).toBeNull()
    expect(screen.queryByText('EXPECTED TO DATE')).toBeNull()
    // Sales totals still render.
    expect(screen.getByText('$5000.00')).toBeTruthy()
  })

  it('shows PARTIAL with the hourly trend unavailable message when only location succeeded', () => {
    renderOk({
      partial: true,
      complete: false,
      pace: pace({ hourly: [], hourOk: false, hourPartial: true }),
    })
    expect(screen.getAllByText('PARTIAL').length).toBeGreaterThan(0)
    expect(screen.getByText('PARTIAL — HOURLY TREND UNAVAILABLE.')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'HOURLY SALES' })).toBeNull()
    expect(screen.getByText('$5000.00')).toBeTruthy()
  })

  it('flags location-partial totals from the hourly report', () => {
    renderOk({
      partial: true,
      complete: false,
      pace: pace({ locationPartial: true }),
    })
    expect(screen.getByText('PARTIAL — LOCATION ROWS UNAVAILABLE; SALES TOTALS COME FROM THE HOURLY REPORT.')).toBeTruthy()
  })

  it('shows TRUNCATED for a truncated location or hourly report', () => {
    const { rerender } = renderOk({ truncated: true, complete: false })
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText(/THE POS RETURNED ITS ROW LIMIT/)).toBeTruthy()

    rerender(
      <SalesPaceWidget
        result={{
          status: 'OK',
          view: view({ pace: pace({ hourTruncated: true }) }),
        }}
      />,
    )
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText('HOURLY ROWS WERE TRUNCATED BY THE POS.')).toBeTruthy()
  })

  it('shows TRUNCATED + incomplete totals warning when truncated and partial', () => {
    renderOk({ truncated: true, partial: true, complete: false })
    expect(screen.getByText(/DID NOT RETURN FULL TOTALS/)).toBeTruthy()
  })

  it('keeps the last good data and shows one consolidated refresh-failed warning after a later error', () => {
    renderOk({}, { error: 'HTTP 502' })
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('REFRESH FAILED — SHOWING 01:05 DATA')).toBeTruthy()
    expect(screen.getAllByText(/REFRESH FAILED/)).toHaveLength(1)
    expect(screen.queryByText(/REFRESH FAILED — HTTP 502/)).toBeNull()
  })

  it('shows the detailed refresh error when there is no last-good timestamp', () => {
    render(
      <SalesPaceWidget
        result={{ status: 'OK', view: view() }}
        error="HTTP 502"
      />,
    )
    expect(screen.getByText('REFRESH FAILED — HTTP 502')).toBeTruthy()
    expect(screen.getAllByText(/REFRESH FAILED/)).toHaveLength(1)
  })

  it('renders totals without the pace blocks when pace is absent', () => {
    renderOk({ pace: undefined })
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('PACE DATA MISSING — PRESS REFRESH TO RETRY.')).toBeTruthy()
    expect(screen.queryByText('BUDGET vs PACE')).toBeNull()
  })
})

describe('SalesPaceWidget — non-OK states', () => {
  it('shows LOADING before the first response', () => {
    render(<SalesPaceWidget result={null} />)
    expect(screen.getByText('LOADING')).toBeTruthy()
  })

  it('shows an error panel when the first load fails', () => {
    render(<SalesPaceWidget result={null} error="COULD NOT REACH THE SERVER" />)
    expect(screen.getByText(/COULD NOT LOAD SALES VS BUDGET/)).toBeTruthy()
  })

  it('renders SELECT_VENUE, NOT_CONFIGURED, AUTH_FAILED and ERROR results', () => {
    const { rerender } = render(
      <SalesPaceWidget
        result={{ status: 'SELECT_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' }}
      />,
    )
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()

    rerender(
      <SalesPaceWidget result={{ status: 'NOT_CONFIGURED', message: 'SWIFT POS NOT CONNECTED' }} />,
    )
    expect(screen.getByText(/SWIFT POS NOT CONNECTED/)).toBeTruthy()
    expect(screen.getByText('SETTINGS → SWIFT POS')).toBeTruthy()

    rerender(
      <SalesPaceWidget
        result={{ status: 'AUTH_FAILED', message: 'NOT A SWIFTDOSNET ENDPOINT', authFailed: false }}
      />,
    )
    expect(screen.getByText('NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy()

    rerender(
      <SalesPaceWidget result={{ status: 'ERROR', message: 'COULD NOT REACH SWIFTDOSNET' }} />,
    )
    expect(screen.getByText(/COULD NOT LOAD SALES VS BUDGET/)).toBeTruthy()
    expect(screen.getByText(/COULD NOT REACH SWIFTDOSNET/)).toBeTruthy()
  })

  it('renders NO_ACCESS without any sales content', () => {
    render(<SalesPaceWidget result={{ status: 'NO_ACCESS' }} />)
    expect(screen.getByText('NO ACCESS TO SWIFT POS SALES.')).toBeTruthy()
  })
})
