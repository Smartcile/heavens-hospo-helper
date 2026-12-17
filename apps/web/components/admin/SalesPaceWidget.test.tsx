import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SalesPaceWidget } from '@/components/admin/SalesPaceWidget'
import type { SalesPaceOpenHours, SalesPacePayload } from '@/lib/sales-pace'
import type { SwiftPosSalesSummaryView } from '@/lib/swiftpos-sales-summary'
import { WIDGET_HELP } from '@/lib/widget-help'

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
    openHours: null,
    budgetAccess: true,
    budget: { date: '2026-12-15', amount: 8000 },
    monthToDate: {
      from: '2026-12-01',
      to: '2026-12-15',
      budgetAmount: 20000,
      actualGross: 9500,
      salesOk: true,
    },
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
    // Gross summary + TODAY — BUDGET ACHIEVEMENT actual sales share today's gross.
    expect(screen.getAllByText('$5000.00')).toHaveLength(2)
    expect(screen.getByText('$4347.83')).toBeTruthy()
    expect(screen.getByText('100')).toBeTruthy()
    expect(screen.getByText('$50.00')).toBeTruthy()

    expect(screen.getByText('BUDGET')).toBeTruthy()
    expect(screen.getAllByText('$8000.00')).toHaveLength(2)
    expect(screen.getByText('EXPECTED TO DATE')).toBeTruthy()
    expect(screen.getByText('$4000.00')).toBeTruthy()
    expect(screen.getByText('AHEAD')).toBeTruthy()
    expect(screen.getByText('+$1000.00 (+25.0%)')).toBeTruthy()
    expect(screen.getByText('BUDGET ACHIEVED')).toBeTruthy()
    expect(screen.queryByText('BUDGET USED')).toBeNull()
    expect(screen.getAllByText('62.5%')).toHaveLength(2)

    // Today's full-budget achievement block.
    expect(screen.getByText('TODAY — BUDGET ACHIEVEMENT')).toBeTruthy()
    expect(screen.getByText("TODAY'S BUDGET")).toBeTruthy()
    expect(screen.getByText('-$3000.00')).toBeTruthy()
    expect(screen.getAllByText('VARIANCE')).toHaveLength(3)

    // Month-to-date block.
    expect(screen.getByText('MONTH TO DATE')).toBeTruthy()
    expect(screen.getByText('1 DEC – 15 DEC')).toBeTruthy()
    expect(screen.getByText('MONTH TO DATE FOLLOWS THE SAME VENUE TRADING-DAY RANGE AS TODAY.')).toBeTruthy()
    expect(screen.getByText('BUDGET TO DATE')).toBeTruthy()
    expect(screen.getByText('$20000.00')).toBeTruthy()
    expect(screen.getByText('$9500.00')).toBeTruthy()
    expect(screen.getByText('-$10500.00')).toBeTruthy()
    expect(screen.getByText('47.5%')).toBeTruthy()
    expect(screen.getAllByText('ACTUAL SALES')).toHaveLength(2)
    expect(screen.getAllByText('ACHIEVED')).toHaveLength(2)
  })

  it('colours today and month-to-date variance by achievement sign', () => {
    renderOk({
      totals: {
        gross: 9000,
        net: 7826.09,
        gst: 1173.91,
        receipts: 100,
        qty: 120,
        avg: 90,
      },
      pace: pace({
        budget: { date: '2026-12-15', amount: 8000 },
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 8000,
          actualGross: 9500,
          salesOk: true,
        },
      }),
    })
    // Today: 9000 vs 8000 → +1000 above budget; pace variance is +5000.
    expect(screen.getByText('+$1000.00').className).toContain('text-success')
    // MTD: 9500 vs 8000 → +1500 above budget.
    expect(screen.getByText('+$1500.00').className).toContain('text-success')
    expect(screen.getAllByText('112.5%')).toHaveLength(2)
    expect(screen.getByText('118.8%')).toBeTruthy()
  })

  it('shows negative achievement variance in danger colour', () => {
    renderOk()
    expect(screen.getByText('-$3000.00').className).toContain('text-danger')
    expect(screen.getByText('-$10500.00').className).toContain('text-danger')
  })

  it('shows ZERO BUDGET achievement values without percentages on a zero-budget day', () => {
    renderOk({ pace: pace({ budget: { date: '2026-12-15', amount: 0 } }) })
    expect(screen.getByText('ZERO BUDGET')).toBeTruthy()
    expect(screen.getByText('ZERO BUDGET FOR THIS DAY — NO PACE TO COMPARE.')).toBeTruthy()
    // Both pace and today achievement show variance = actual (+$5000.00).
    expect(screen.getAllByText('+$5000.00')).toHaveLength(2)
    // Pace budget, expected-to-date and today's budget are all $0.00.
    expect(screen.getAllByText('$0.00')).toHaveLength(3)
    expect(screen.getByText('$20000.00')).toBeTruthy()
  })

  it('handles a zero-budget month with variance = actual and no achieved percentage', () => {
    renderOk({
      pace: pace({
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 0,
          actualGross: 9500,
          salesOk: true,
        },
      }),
    })
    expect(screen.getByText('$0.00')).toBeTruthy()
    expect(screen.getByText('+$9500.00').className).toContain('text-success')
    expect(screen.getByText('—')).toBeTruthy()
  })

  it('shows NO MONTH BUDGET SET when the month has no budget days', () => {
    renderOk({
      pace: pace({
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: null,
          actualGross: null,
          salesOk: false,
        },
      }),
    })
    expect(screen.getByText('MONTH TO DATE')).toBeTruthy()
    expect(screen.getByText('NO MONTH BUDGET SET.')).toBeTruthy()
    expect(screen.queryByText('BUDGET TO DATE')).toBeNull()
    // Today's budget achievement still renders.
    expect(screen.getByText('TODAY — BUDGET ACHIEVEMENT')).toBeTruthy()
  })

  it('shows the month-to-date block even when today has no budget day', () => {
    renderOk({ pace: pace({ budget: null, budgetAccess: true }) })
    expect(screen.getByText('NO BUDGET SET FOR 2026-12-15.')).toBeTruthy()
    expect(screen.queryByText('TODAY — BUDGET ACHIEVEMENT')).toBeNull()
    expect(screen.getByText('MONTH TO DATE')).toBeTruthy()
    expect(screen.getByText('$20000.00')).toBeTruthy()
    expect(screen.getByText('-$10500.00')).toBeTruthy()
  })

  it('keeps a month-to-date sales failure local instead of flipping the widget to PARTIAL', () => {
    renderOk({
      pace: pace({
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 20000,
          actualGross: null,
          salesOk: false,
        },
      }),
    })
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.queryByText('PARTIAL')).toBeNull()
    expect(screen.getByText('MONTH-TO-DATE SALES UNAVAILABLE — PRESS REFRESH TO RETRY.')).toBeTruthy()
    expect(screen.getByText('$20000.00')).toBeTruthy()
    expect(screen.getAllByText('$5000.00')).toHaveLength(2)
  })

  it('notes a partial month-to-date vendor total', () => {
    renderOk({
      pace: pace({
        monthToDate: {
          from: '2026-12-01',
          to: '2026-12-15',
          budgetAmount: 20000,
          actualGross: 9500,
          salesOk: true,
          salesPartial: true,
        },
      }),
    })
    expect(
      screen.getByText('MONTH-TO-DATE SALES MAY BE INCOMPLETE — THE POS RETURNED ITS ROW LIMIT.'),
    ).toBeTruthy()
  })

  it('renders the 24-hour series with the current hour highlighted and future hours zero-height', () => {
    const { container } = renderOk()
    const bars = Array.from(container.querySelectorAll('rect[data-hour]'))
    expect(bars).toHaveLength(24)
    const current = container.querySelector('rect[data-current="true"]')
    expect(current?.getAttribute('data-hour')).toBe('12')
    expect(container.querySelectorAll('rect[data-current="true"]')).toHaveLength(1)
    expect(screen.getByText('NOW 12:00')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'HOURLY SALES' })).toBeTruthy()
    // Bars after 12:00 are future slots: zero height and flagged (#496).
    for (const bar of bars) {
      const hour = Number(bar.getAttribute('data-hour'))
      if (hour > 12) {
        expect(bar.getAttribute('data-future')).toBe('true')
        expect(bar.getAttribute('height')).toBe('0')
      } else {
        expect(bar.getAttribute('data-future')).toBe('false')
      }
    }
    expect(Number(bars[12].getAttribute('height'))).toBeGreaterThan(0)
    // The default fixture has no non-zero future rows → no out-of-elapsed note.
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('never charts a non-zero future bucket and shows an amber note naming hours and amount', () => {
    const { container } = renderOk({
      pace: pace({
        currentHour: 12,
        hourly: [
          { key: '9', label: '09', gross: 100, net: 86.96, gst: 13.04, receipts: 2, qty: 3, avg: 50 },
          { key: '12', label: '12', gross: 300, net: 260.87, gst: 39.13, receipts: 6, qty: 9, avg: 50 },
          { key: '16', label: '16', gross: 80.25, net: 69.78, gst: 10.47, receipts: 2, qty: 4, avg: 40.13 },
          { key: '18', label: '18', gross: 20, net: 17.39, gst: 2.61, receipts: 1, qty: 1, avg: 20 },
          { key: '20', label: '20', gross: 0, net: 0, gst: 0, receipts: 0, qty: 0, avg: null },
        ],
      }),
    })
    const futureBar = container.querySelector('rect[data-hour="16"]')
    expect(futureBar?.getAttribute('data-future')).toBe('true')
    expect(futureBar?.getAttribute('height')).toBe('0')
    expect(container.querySelector('rect[data-hour="18"]')?.getAttribute('height')).toBe('0')
    // Elapsed bars still scale against elapsed hours only.
    expect(container.querySelector('rect[data-hour="12"]')?.getAttribute('height')).toBe('44')
    expect(Number(container.querySelector('rect[data-hour="9"]')?.getAttribute('height'))).toBeGreaterThan(0)

    const note = screen.getByRole('note')
    expect(note.className).toContain('text-warning')
    expect(note.textContent).toBe(
      'POS RETURNED SALES FOR HOURS AFTER 12:00 (16:00 $80.25 · 18:00 $20.00) — NOT CHARTED; LINES SOLD EARLIER AND RECEIPTED TODAY. $100.25 REMAINS IN TODAY\'S GROSS.',
    )
    // Money stays in today's gross — nothing is silently dropped.
    expect(screen.getAllByText('$5000.00')).toHaveLength(2)
  })

  it('caps the future-hour note list with +N MORE', () => {
    const futureRows = [13, 14, 15, 16, 17].map((hour) => ({
      key: String(hour),
      label: String(hour),
      gross: 10,
      net: 8.7,
      gst: 1.3,
      receipts: 1,
      qty: 1,
      avg: 10,
    }))
    renderOk({
      pace: pace({
        currentHour: 12,
        hourly: futureRows,
      }),
    })
    expect(screen.getByRole('note').textContent).toBe(
      'POS RETURNED SALES FOR HOURS AFTER 12:00 (13:00 $10.00 · 14:00 $10.00 · 15:00 $10.00 · 16:00 $10.00 · +1 MORE) — NOT CHARTED; LINES SOLD EARLIER AND RECEIPTED TODAY. $50.00 REMAINS IN TODAY\'S GROSS.',
    )
  })

  it('draws all bars with no future guard when currentHour is null (legacy payload)', () => {
    const { container } = renderOk({
      pace: pace({
        currentHour: null,
        hourly: [
          { key: '9', label: '09', gross: 100, net: 86.96, gst: 13.04, receipts: 2, qty: 3, avg: 50 },
          { key: '20', label: '20', gross: 200, net: 173.91, gst: 26.09, receipts: 4, qty: 6, avg: 50 },
        ],
      }),
    })
    const bars = Array.from(container.querySelectorAll('rect[data-hour]'))
    expect(bars).toHaveLength(24)
    expect(bars.every((bar) => bar.getAttribute('data-future') === 'false')).toBe(true)
    expect(Number(container.querySelector('rect[data-hour="20"]')?.getAttribute('height'))).toBe(44)
    expect(Number(container.querySelector('rect[data-hour="9"]')?.getAttribute('height'))).toBeGreaterThan(0)
    expect(container.querySelectorAll('rect[data-current="true"]')).toHaveLength(0)
    expect(screen.queryByText('NOW 12:00')).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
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
    renderOk({ pace: pace({ budget: null, budgetAccess: false, monthToDate: null }) })
    expect(screen.getAllByText('NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.')).toHaveLength(1)
    expect(screen.queryByText('$8000.00')).toBeNull()
    expect(screen.queryByText('EXPECTED TO DATE')).toBeNull()
    expect(screen.queryByText('TODAY — BUDGET ACHIEVEMENT')).toBeNull()
    expect(screen.queryByText('MONTH TO DATE')).toBeNull()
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
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)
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
    expect(screen.getAllByText('$5000.00')).toHaveLength(2)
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

describe('SalesPaceWidget location filter caption (#443)', () => {
  it('shows the sales scope and venue-wide budget limit when a filter is active', () => {
    renderOk({}, { locationLabel: 'AKARANA EATERY' })
    expect(
      screen.getByText(
        'SALES: AKARANA EATERY · BUDGET: VENUE-WIDE (NO PER-LOCATION BUDGET)',
      ),
    ).toBeTruthy()
  })

  it('omits the caption when no location filter is selected', () => {
    renderOk()
    expect(screen.queryByText(/NO PER-LOCATION BUDGET/)).toBeNull()
  })
})

describe('SalesPaceWidget — service opening hours (#495)', () => {
  const serviceHours: SalesPaceOpenHours = {
    mode: 'SERVICES',
    configured: true,
    closed: false,
    windows: [
      { startMins: 690, endMins: 870, names: ['LUNCH'] },
      { startMins: 1020, endMins: 1260, names: ['DINNER'] },
    ],
    totalMinutes: 420,
    elapsedOpenMinutes: 150,
    firstOpen: '11:30',
    lastClose: '21:00',
    caption: '11:30–14:30, 17:00–21:00',
  }
  const closedHours: SalesPaceOpenHours = {
    mode: 'CLOSED',
    configured: true,
    closed: true,
    windows: [],
    totalMinutes: 0,
    elapsedOpenMinutes: 0,
    firstOpen: null,
    lastClose: null,
    caption: '',
  }
  const fallbackHours: SalesPaceOpenHours = {
    mode: 'FALLBACK',
    configured: false,
    closed: false,
    windows: [],
    totalMinutes: 0,
    elapsedOpenMinutes: 0,
    firstOpen: null,
    lastClose: null,
    caption: '',
  }

  it('uses the service-hours assumption + caption and frames the hourly chart to open windows', () => {
    const { container } = renderOk({
      tradingDay: {
        date: '2026-12-15',
        start: '11:30',
        label:
          'TRADING DAY 2026-12-15 · SERVICES 11:30–14:30, 17:00–21:00 · DAY BOUNDARY 06:00',
      },
      pace: pace({
        openHours: serviceHours,
        tradingDayStart: '11:30',
        nowClock: '12:00',
        elapsedFraction: 150 / 420,
      }),
    })

    expect(
      screen.getByText(
        'TRADING DAY 2026-12-15 · SERVICES 11:30–14:30, 17:00–21:00 · DAY BOUNDARY 06:00',
      ),
    ).toBeTruthy()
    expect(screen.getByText(/LINEAR PACE — ASSUMES EVEN SALES ACROSS SERVICE HOURS/)).toBeTruthy()
    expect(screen.queryByText(/ACROSS THE TRADING DAY/)).toBeNull()
    expect(
      screen.getByText(/36% ELAPSED AS OF 12:00 \(SERVICES 11:30–14:30, 17:00–21:00\)/),
    ).toBeTruthy()

    // Chart bands map each service window onto the 240-wide (1440 min) viewBox.
    const bands = Array.from(container.querySelectorAll('rect[data-service-window]'))
    expect(bands).toHaveLength(2)
    expect(bands[0].getAttribute('x')).toBe('115')
    expect(bands[0].getAttribute('width')).toBe('30')
    expect(bands[1].getAttribute('x')).toBe('170')
    expect(bands[1].getAttribute('width')).toBe('40')
    expect(container.querySelector('svg[data-chart-framing="SERVICE_HOURS"]')).toBeTruthy()
    expect(container.querySelector('[data-axis="service-hours"]')).toBeTruthy()
    expect(screen.getByText('11:30')).toBeTruthy()
    expect(screen.getByText('21:00')).toBeTruthy()
    expect(screen.queryByText('06:00')).toBeNull()
    expect(screen.queryByText(/NO SERVICES CONFIGURED/)).toBeNull()
  })

  it('shows CLOSED — NO SERVICE HOURS TODAY — NO PACE with no pace badge while keeping budget achievement', () => {
    renderOk({
      tradingDay: {
        date: '2026-12-15',
        start: '06:00',
        label: 'TRADING DAY 2026-12-15 · NO SERVICE HOURS TODAY',
      },
      pace: pace({ openHours: closedHours, elapsedFraction: 0 }),
    })

    expect(screen.getByText('TRADING DAY 2026-12-15 · NO SERVICE HOURS TODAY')).toBeTruthy()
    expect(screen.getByText('CLOSED — NO SERVICE HOURS TODAY — NO PACE')).toBeTruthy()
    expect(screen.queryByText(/AHEAD|BEHIND|ON TRACK/)).toBeNull()
    expect(screen.queryByText('EXPECTED TO DATE')).toBeNull()
    expect(screen.queryByText(/LINEAR PACE/)).toBeNull()
    // Budget achievement + month-to-date remain visible.
    expect(screen.getByText('TODAY — BUDGET ACHIEVEMENT')).toBeTruthy()
    expect(screen.getByText('MONTH TO DATE')).toBeTruthy()
    expect(screen.getAllByText('$5000.00').length).toBeGreaterThan(0)
    expect(screen.getByText('$8000.00')).toBeTruthy()
  })

  it('shows a fallback note + SET UP SERVICES link when no services are configured', () => {
    renderOk({ pace: pace({ openHours: fallbackHours, elapsedFraction: 0.5 }) })

    expect(
      screen.getByText(/NO SERVICES CONFIGURED — USING THE 24-HOUR TRADING DAY/),
    ).toBeTruthy()
    const link = screen.getByRole('link', { name: 'SET UP SERVICES →' })
    expect(link.getAttribute('href')).toBe('/admin/ops?tab=menu&sub=services')
    expect(screen.getByText(/LINEAR PACE — ASSUMES EVEN SALES ACROSS THE TRADING DAY/)).toBeTruthy()
    expect(screen.getByText(/50% ELAPSED AS OF 12:00 \(06:00 START\)/)).toBeTruthy()
    expect(screen.getByText('AHEAD')).toBeTruthy()
  })

  it('renders legacy payloads without openHours as the trading-day pace with no new states', () => {
    const { container } = renderOk({ pace: pace({ openHours: null }) })

    expect(screen.getByText(/LINEAR PACE — ASSUMES EVEN SALES ACROSS THE TRADING DAY/)).toBeTruthy()
    expect(screen.getByText(/50% ELAPSED AS OF 12:00 \(06:00 START\)/)).toBeTruthy()
    expect(screen.queryByText(/NO SERVICES CONFIGURED/)).toBeNull()
    expect(screen.queryByText('CLOSED — NO SERVICE HOURS TODAY — NO PACE')).toBeNull()
    expect(container.querySelectorAll('rect[data-service-window]')).toHaveLength(0)
    expect(container.querySelector('svg[data-chart-framing="TRADING_DAY"]')).toBeTruthy()
  })
})

describe('SalesPaceWidget — metric explanations (#497)', () => {
  it('adds a ? button beside every metric label and opens EXPECTED TO DATE on click', () => {
    renderOk()

    for (const name of [
      'WHAT IS GROSS (GST INCL)?',
      'WHAT IS NET?',
      'WHAT IS RECEIPTS?',
      'WHAT IS AVG?',
      'WHAT IS BUDGET?',
      'WHAT IS EXPECTED TO DATE?',
      'WHAT IS BUDGET ACHIEVED?',
      'WHAT IS PACE BAND?',
      'WHAT IS LINEAR PACE?',
      'WHAT IS TODAY — BUDGET ACHIEVEMENT?',
      "WHAT IS TODAY'S BUDGET?",
      'WHAT IS BUDGET TO DATE?',
      'WHAT IS MONTH TO DATE?',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
    expect(screen.getAllByRole('button', { name: 'WHAT IS VARIANCE?' })).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'WHAT IS ACTUAL SALES?' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'WHAT IS ACHIEVED?' })).toHaveLength(2)

    const expectedTip = screen.getByRole('button', { name: 'WHAT IS EXPECTED TO DATE?' })
    expect(expectedTip.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.queryByText(WIDGET_HELP['SALES_PACE.EXPECTED_TO_DATE'].body)).toBeNull()

    fireEvent.click(expectedTip)
    expect(expectedTip.getAttribute('aria-expanded')).toBe('true')
    const tip = screen.getByRole('tooltip')
    expect(tip.id).toBe(expectedTip.getAttribute('aria-controls'))
    expect(tip.textContent).toContain(WIDGET_HELP['SALES_PACE.EXPECTED_TO_DATE'].body)
  })

  it('explains the NO BUDGET, ZERO BUDGET and location-filter notes', () => {
    renderOk({ pace: pace({ budget: null, budgetAccess: true }) })
    fireEvent.click(screen.getByRole('button', { name: 'WHAT IS NO BUDGET?' }))
    expect(screen.getByRole('tooltip').textContent).toContain(WIDGET_HELP['SALES_PACE.NO_BUDGET'].body)
  })

  it('explains the zero-budget state', () => {
    renderOk({ pace: pace({ budget: { date: '2026-12-15', amount: 0 } }) })
    fireEvent.click(screen.getByRole('button', { name: 'WHAT IS ZERO BUDGET?' }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      WIDGET_HELP['SALES_PACE.ZERO_BUDGET'].body,
    )
  })

  it('explains the location filter caption', () => {
    renderOk({}, { locationLabel: 'AKARANA EATERY' })
    fireEvent.click(screen.getByRole('button', { name: 'WHAT IS LOCATION FILTER?' }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      WIDGET_HELP['SALES_PACE.LOCATION_NOTE'].body,
    )
  })
})
