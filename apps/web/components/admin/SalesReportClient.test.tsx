import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SalesReportClient } from '@/components/admin/SalesReportClient'
import { formatDateLong, formatDateRange } from '@/lib/date-nav'
import type { SalesReportView } from '@/lib/swiftpos-sales-report'
import {
  buildSalesReportBudgetBlock,
  type SalesReportBudgetBlock,
} from '@/lib/swiftpos-sales-report-budget'

interface Reply {
  status?: number
  body: unknown
}

function jsonReply(reply: Reply): Promise<Response> {
  const status = reply.status ?? 200
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => reply.body,
  } as Response)
}

function setupFetch(
  handler: Reply | ((url: URL) => Reply),
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((input: string) => {
    const url = new URL(String(input), 'http://localhost')
    const reply = typeof handler === 'function' ? handler(url) : handler
    return jsonReply(reply)
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

function view(
  overrides: Partial<SalesReportView> = {},
): SalesReportView & { state: 'OK' } {
  return {
    state: 'OK',
    venueId: 'v1',
    venueName: 'TEST VENUE',
    sharedFrom: null,
    from: '2026-12-14',
    to: '2026-12-15',
    groupBy: 'day',
    timezone: 'Pacific/Auckland',
    today: '2026-12-15',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
      defaulted: true,
    },
    locationOptions: [
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'UPSTAIRS' },
    ],
    appliedLocations: [],
    filter: { locations: [] },
    rows: [
      {
        key: '2026-12-14',
        label: '2026-12-14',
        gross: 600,
        net: 521.74,
        gst: 78.26,
        receipts: 12,
        qty: 24,
        avg: 50,
      },
      {
        key: '2026-12-15',
        label: '2026-12-15',
        gross: 400,
        net: 347.83,
        gst: 52.17,
        receipts: 8,
        qty: 16,
        avg: 50,
      },
    ],
    totals: {
      gross: 1000,
      net: 869.57,
      gst: 130.43,
      receipts: 20,
      qty: 40,
      avg: 50,
    },
    totalsSource: 'VENDOR',
    adjustments: { gross: 10, net: 10, gst: 0 },
    truncated: false,
    partial: false,
    complete: true,
    warnings: [],
    fetchedAt: '2026-12-15T01:02:03.000Z',
    cached: false,
    ...overrides,
  }
}

function monthPanel(index = 0): HTMLElement {
  const panel = document.querySelector(`[data-month-index="${index}"]`)
  if (!panel) throw new Error(`MONTH PANEL ${index} NOT FOUND`)
  return panel as HTMLElement
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('SalesReportClient — report states, chart and explainer', () => {
  it('auto-loads the venue trading day, renders summary cards, share table, chart, status, adjustments and explainer', async () => {
    const fetchMock = setupFetch({ body: view() })
    render(<SalesReportClient venueId="v1" />)

    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    const initial = fetchMock.mock.calls[0]
    const initialUrl = new URL(String(initial[0]), 'http://localhost')
    expect(initialUrl.pathname).toBe('/api/admin/swiftpos/sales/report')
    expect(initialUrl.searchParams.get('venueId')).toBe('v1')
    expect(initialUrl.searchParams.get('groupBy')).toBe('day')
    expect(initialUrl.searchParams.has('from')).toBe(false)
    expect(initialUrl.searchParams.has('to')).toBe(false)
    expect(initialUrl.searchParams.has('refresh')).toBe(false)

    // Initial load fills the shared DateNav range from the venue trading day response.
    const dateNav = screen.getByTitle('SELECT DATE')
    expect(dateNav.textContent).toBe(
      formatDateRange({ start: '2026-12-14', end: '2026-12-15' }),
    )
    expect(screen.getByText(/BLANK DATES = VENUE TRADING DAY \(2026-12-15\)/)).toBeTruthy()

    // The popover marks the venue's today (2026-12-15), not the browser clock.
    fireEvent.click(dateNav)
    expect(
      within(monthPanel(0)).getByText('15').getAttribute('aria-current'),
    ).toBe('date')
    fireEvent.keyDown(window, { key: 'Escape' })

    // Summary cards (+ adjustments).
    expect(screen.getByText('GROSS (GST INCL)')).toBeTruthy()
    expect(screen.getAllByText('$1000.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$869.57').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$130.43').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$50.00').length).toBeGreaterThan(0)
    expect(screen.getByText('HEADER ADJUSTMENTS — TIPS / ROUNDING')).toBeTruthy()
    expect(screen.getAllByText('+$10.00').length).toBeGreaterThan(0)
    expect(screen.getByText('$1010.00')).toBeTruthy()

    // Share % table.
    const table = screen.getByRole('table')
    const day1 = within(table).getByText('2026-12-14').closest('tr')
    expect(day1?.textContent).toContain('60.0%')
    const day2 = within(table).getByText('2026-12-15').closest('tr')
    expect(day2?.textContent).toContain('40.0%')

    // Status + venue-local fetched caption + trading day label.
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('FETCHED 2026-12-15 14:02')).toBeTruthy()
    expect(screen.getByText(/TRADING DAY 2026-12-15 · 06:00–06:00/)).toBeTruthy()
    expect(screen.getByText('SCOPE ALL LOCATIONS')).toBeTruthy()

    // Inline-SVG chart (no dependency) with accessible title + per-bar tooltips.
    const chart = screen.getByRole('img', { name: 'TEST VENUE — SALES BY DAY — GROSS CHART' })
    expect(chart.querySelector('title')?.textContent).toContain('2026-12-14=$600.00')
    expect(chart.querySelectorAll('rect').length).toBe(2)
    const barTitles = Array.from(chart.querySelectorAll('rect title')).map((node) => node.textContent)
    expect(barTitles.some((text) => text?.includes('2026-12-14: $600.00 gross'))).toBe(true)

    // HOW THESE NUMBERS WORK explainer covers every caveat.
    expect(screen.getByText('HOW THESE NUMBERS WORK')).toBeTruthy()
    for (const heading of [
      'RECEIPT TIME VS SOLD TIME',
      'GROSS, NET, GST AND RECEIPTS',
      'COUNTED LINES AND EXCLUSIONS',
      'TRADING DAY AND DATE-ONLY BOUNDS',
      'TENDER / MEDIA — LARGEST TENDER ONLY',
      'LOCATIONS AND SHARED SWIFT POS',
      'TIPS AND HEADER ADJUSTMENTS',
      'ACTUAL VS BUDGET',
    ]) {
      expect(screen.getByText(heading)).toBeTruthy()
    }
    expect(screen.getByText(/332 LINES \/ \$7,315\.00/)).toBeTruthy()
    expect(screen.getByText(/TOTALS\.GROSS \+ ADJUSTMENTS\.GROSS = RECEIPT HEADER \/ TENDER TOTAL/)).toBeTruthy()
    expect(screen.getByText(/VENUE-WIDE ONLY, NEVER SPLIT BY SWIFT POS LOCATION/)).toBeTruthy()
  })

  it('shows configured-location scope, master-group attribution caption and the attributed-no-adjustments caveat (#552)', async () => {
    setupFetch({
      body: view({
        locationScope: { source: 'CONFIGURED', locations: [1] },
        locationOptions: [{ id: '1', name: 'AKARANA EATERY' }],
        masterGroupAttribution: { configured: true, applied: true, reason: null },
        adjustments: null,
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText('SCOPE AKARANA EATERY')).toBeTruthy()
    expect(screen.getByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeTruthy()
    expect(
      screen.getByText(
        /HEADER ADJUSTMENTS CANNOT BE RECONCILED WHILE SALES ARE ATTRIBUTED BY MASTER GROUP/,
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/THIS SWIFTDOSNET BUILD CANNOT RECONCILE/)).toBeNull()
  })

  it('ties the chart block to the active venue and shows SHARED FROM when the source is shared (#626)', async () => {
    setupFetch({
      body: view({ venueName: 'EVENTS VENUE', sharedFrom: 'AKARANA EATERY' }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    // Report header stays as-is; the chart block repeats the venue + shared source.
    expect(screen.getByText('EVENTS VENUE · SHARED FROM AKARANA EATERY')).toBeTruthy()
    expect(screen.getByText('GROSS BY DAY — CHART')).toBeTruthy()
    expect(screen.getByText('EVENTS VENUE')).toBeTruthy()
    const badge = screen.getByText('SHARED FROM AKARANA EATERY')
    expect(badge.className).toContain('border-info/60')
    expect(badge.className).toContain('text-info')
    const chart = screen.getByRole('img', {
      name: 'EVENTS VENUE (SHARED FROM AKARANA EATERY) — SALES BY DAY — GROSS CHART',
    })
    expect(chart.querySelector('title')?.textContent).toContain('EVENTS VENUE')
  })

  it('shows the venue on the chart block without a shared label when the venue owns its connection (#626)', async () => {
    setupFetch({ body: view({ venueName: 'EVENTS VENUE', sharedFrom: null }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.queryByText(/SHARED FROM/)).toBeNull()
    // Report header + chart caption both name the active venue.
    expect(screen.getAllByText('EVENTS VENUE')).toHaveLength(2)
    expect(
      screen.getByRole('img', { name: 'EVENTS VENUE — SALES BY DAY — GROSS CHART' }),
    ).toBeTruthy()
  })

  it('shows a visible not-applied note when the vendor ignores the attribution map (#552)', async () => {
    setupFetch({
      body: view({
        masterGroupAttribution: {
          configured: true,
          applied: false,
          reason:
            'SWIFTDOSNET DID NOT CONFIRM MASTER-GROUP ATTRIBUTION — AN OLD BUILD IGNORES THE ATTRIBUTE PARAMETER; SHOWING POS-LOCATION SALES.',
        },
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(
      screen.getByText(
        'MASTER GROUP ATTRIBUTION NOT APPLIED — SWIFTDOSNET DID NOT CONFIRM MASTER-GROUP ATTRIBUTION — AN OLD BUILD IGNORES THE ATTRIBUTE PARAMETER; SHOWING POS-LOCATION SALES.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeNull()
  })

  it('uses venue-aware presets, custom dates, groupBy and repeated location params in the request URL', async () => {
    const fetchMock = setupFetch((url) => ({
      body: view({
        from: url.searchParams.get('from') ?? '2026-12-14',
        to: url.searchParams.get('to') ?? '2026-12-15',
        groupBy: url.searchParams.get('groupBy') ?? 'day',
        appliedLocations: url.searchParams.getAll('location').map(Number),
      }),
    }))
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    // Presets use the venue trading-day key from the API (2026-12-15), not the browser clock,
    // and each preset/picker change auto-runs the report (#578).
    const presets = screen.getByRole('group', { name: 'DATE PRESETS' })
    expect(
      within(presets).getByRole('button', { name: 'TODAY' }).getAttribute('aria-pressed'),
    ).toBe('true')
    fireEvent.click(within(presets).getByRole('button', { name: 'TODAY' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(2))
    expect(
      within(presets).getByRole('button', { name: 'TODAY' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(screen.getByTitle('SELECT DATE').textContent).toBe(formatDateLong('2026-12-15'))
    const todayUrl = new URL(String(fetchMock.mock.calls[1][0]), 'http://localhost')
    expect(todayUrl.searchParams.get('from')).toBe('2026-12-15')
    expect(todayUrl.searchParams.get('to')).toBe('2026-12-15')

    await waitFor(() => expect(screen.getByText('↻ RUN REPORT')).toBeTruthy())
    fireEvent.click(within(presets).getByRole('button', { name: 'THIS MONTH' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(3))
    expect(
      within(presets).getByRole('button', { name: 'THIS MONTH' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(screen.getByTitle('SELECT DATE').textContent).toBe(
      formatDateRange({ start: '2026-12-01', end: '2026-12-15' }),
    )
    const monthUrl = new URL(String(fetchMock.mock.calls[2][0]), 'http://localhost')
    expect(monthUrl.searchParams.get('from')).toBe('2026-12-01')
    expect(monthUrl.searchParams.get('to')).toBe('2026-12-15')

    await waitFor(() => expect(screen.getByText('↻ RUN REPORT')).toBeTruthy())
    fireEvent.click(within(presets).getByRole('button', { name: 'YESTERDAY' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(4))
    expect(
      within(presets).getByRole('button', { name: 'YESTERDAY' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      within(presets).getByRole('button', { name: 'THIS MONTH' }).getAttribute('aria-pressed'),
    ).toBe('false')
    expect(screen.getByTitle('SELECT DATE').textContent).toBe(formatDateLong('2026-12-14'))

    await waitFor(() => expect(screen.getByText('↻ RUN REPORT')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('GROUP BY'), { target: { value: 'location' } })
    fireEvent.click(screen.getByRole('button', { name: 'MAIN BAR' }))
    fireEvent.click(screen.getByRole('button', { name: 'UPSTAIRS' }))
    fireEvent.click(screen.getByText('↻ RUN REPORT'))

    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(5))
    const runUrl = new URL(String(fetchMock.mock.calls[4][0]), 'http://localhost')
    expect(runUrl.searchParams.get('venueId')).toBe('v1')
    expect(runUrl.searchParams.get('from')).toBe('2026-12-14')
    expect(runUrl.searchParams.get('to')).toBe('2026-12-14')
    expect(runUrl.searchParams.get('groupBy')).toBe('location')
    expect(runUrl.searchParams.getAll('location')).toEqual(['1', '2'])
    expect(runUrl.searchParams.has('refresh')).toBe(false)

    // Custom range via the shared DateNav popover switches to custom and auto-runs with refresh absent.
    await waitFor(() => expect(screen.getByText('↻ RUN REPORT')).toBeTruthy())
    fireEvent.click(screen.getByText('SELECT'))
    fireEvent.click(screen.getByText('CUSTOM'))
    fireEvent.click(within(monthPanel(0)).getByText('10'))
    fireEvent.click(within(monthPanel(0)).getByText('11'))
    fireEvent.click(screen.getByText('APPLY'))
    expect(screen.getByTitle('SELECT DATE').textContent).toBe(
      formatDateRange({ start: '2026-12-10', end: '2026-12-11' }),
    )
    expect(
      within(presets)
        .getAllByRole('button')
        .every((button) => button.getAttribute('aria-pressed') === 'false'),
    ).toBe(true)
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(6))
    const customUrl = new URL(String(fetchMock.mock.calls[5][0]), 'http://localhost')
    expect(customUrl.searchParams.get('from')).toBe('2026-12-10')
    expect(customUrl.searchParams.get('to')).toBe('2026-12-11')
    expect(customUrl.searchParams.getAll('location')).toEqual(['1', '2'])
    expect(customUrl.searchParams.has('refresh')).toBe(false)

    await waitFor(() => expect(screen.getByText('↻ REFRESH')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'MAIN BAR' }))
    fireEvent.click(screen.getByText('↻ REFRESH'))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(7))
    const refreshUrl = new URL(String(fetchMock.mock.calls[6][0]), 'http://localhost')
    expect(refreshUrl.searchParams.get('from')).toBe('2026-12-10')
    expect(refreshUrl.searchParams.get('to')).toBe('2026-12-11')
    expect(refreshUrl.searchParams.getAll('location')).toEqual(['2'])
    expect(refreshUrl.searchParams.get('refresh')).toBe('1')
  })

  it('shows warnings, PARTIAL and TRUNCATED captions and the missing-adjustments caveat', async () => {
    setupFetch({
      body: view({
        partial: true,
        complete: false,
        warnings: ['WIDE RANGE — 45 DAYS. THE POS RETURNS AT MOST 1,000 ROWS PER CALL.'],
        adjustments: null,
      }),
    })
    const { unmount } = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText(/WIDE RANGE — 45 DAYS/)).toBeTruthy()
    expect(screen.getByText(/PARTIAL — ONE OR MORE LOCATION CALLS FAILED/)).toBeTruthy()
    expect(screen.getByText(/HEADER ADJUSTMENTS NOT REPORTED/)).toBeTruthy()
    unmount()

    setupFetch({
      body: view({
        truncated: true,
        complete: false,
        rows: [view().rows[0]],
        totalsSource: 'VENDOR',
      }),
    })
    const truncated = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('TRUNCATED')).toBeTruthy())
    expect(screen.getByText(/TOTALS ARE THE POS FULL-SET TOTALS WHEN PROVIDED/)).toBeTruthy()
    // Vendor totals still win over the single returned row.
    expect(screen.getAllByText('$1000.00').length).toBeGreaterThan(0)
    truncated.unmount()

    setupFetch({
      body: view({
        truncated: true,
        partial: true,
        complete: false,
        totalsSource: 'ROWS',
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('TRUNCATED')).toBeTruthy())
    expect(screen.getByText(/TOTALS ARE SUMMED FROM THE VISIBLE ROWS ONLY/)).toBeTruthy()
  })

  it('renders non-OK states (select venue, no access, not configured, auth failed, server error, validation error)', async () => {
    const select = render(<SalesReportClient venueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())
    select.unmount()

    setupFetch({ status: 403, body: { error: 'Forbidden' } })
    const denied = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('NO ACCESS TO SWIFT POS SALES.')).toBeTruthy())
    denied.unmount()

    setupFetch({
      body: {
        state: 'NOT_CONFIGURED',
        error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
        today: '2026-12-15',
        timezone: 'Pacific/Auckland',
        from: '2026-12-15',
        to: '2026-12-15',
      },
    })
    const notConfigured = render(<SalesReportClient venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/SWIFT POS NOT CONNECTED/)).toBeTruthy(),
    )
    expect(screen.getByRole('link', { name: 'SETTINGS → SWIFT POS' }).getAttribute('href')).toBe(
      '/admin/settings?tab=swiftpos',
    )
    notConfigured.unmount()

    setupFetch({ body: { state: 'AUTH_FAILED', error: 'NOT A SWIFTDOSNET ENDPOINT' } })
    const auth = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy())
    auth.unmount()

    setupFetch({
      body: {
        state: 'ERROR',
        error: 'SWIFTDOSNET RETURNED GROUPBY DAY INSTEAD OF LOCATION — CHECK THE VENDOR CONTRACT',
      },
    })
    const drift = render(<SalesReportClient venueId="v1" />)
    await waitFor(() =>
      expect(
        screen.getByText(
          'SWIFTDOSNET RETURNED GROUPBY DAY INSTEAD OF LOCATION — CHECK THE VENDOR CONTRACT',
        ),
      ).toBeTruthy(),
    )
    drift.unmount()

    let call = 0
    setupFetch(() => {
      call += 1
      return call === 1 ? { body: view() } : { status: 400, body: { error: 'FROM MUST NOT BE AFTER TO' } }
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    fireEvent.click(screen.getByText('SELECT'))
    fireEvent.click(within(monthPanel(0)).getByText('20'))
    fireEvent.click(screen.getByText('APPLY'))
    // The date picker change auto-runs the report (#578) and the validation error renders.
    await waitFor(() => expect(screen.getByText('FROM MUST NOT BE AFTER TO')).toBeTruthy())
  })

  it('reconcile view fetches day, location and media from the same endpoint and shows adjustments + comparison note', async () => {
    const fetchMock = setupFetch((url) => {
      const groupBy = url.searchParams.get('groupBy') ?? 'day'
      if (groupBy === 'location') {
        return {
          body: view({
            groupBy: 'location',
            from: '2026-12-14',
            to: '2026-12-15',
            rows: [
              {
                key: '1',
                label: 'MAIN BAR',
                gross: 1000,
                net: 869.57,
                gst: 130.43,
                receipts: 20,
                qty: 40,
                avg: 50,
              },
            ],
            totals: {
              gross: 1000,
              net: 869.57,
              gst: 130.43,
              receipts: 20,
              qty: 40,
              avg: 50,
            },
          }),
        }
      }
      if (groupBy === 'media') {
        return {
          body: view({
            groupBy: 'media',
            from: '2026-12-14',
            to: '2026-12-15',
            rows: [
              {
                key: '1',
                label: 'EFTPOS',
                gross: 1000,
                net: 869.57,
                gst: 130.43,
                receipts: 20,
                qty: 40,
                avg: 50,
              },
            ],
            totals: {
              gross: 1000,
              net: 869.57,
              gst: 130.43,
              receipts: 20,
              qty: 40,
              avg: 50,
            },
            adjustments: null,
          }),
        }
      }
      return { body: view() }
    })

    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'RECONCILE' }))
    expect(
      screen.getByText(/RUN RECONCILE TO LOAD TOTALS BY DAY, LOCATION AND TENDER \/ MEDIA/),
    ).toBeTruthy()
    fireEvent.click(screen.getByText('↻ RUN RECONCILE'))

    await waitFor(() => expect(screen.getByText('RECONCILE — BY DAY')).toBeTruthy())
    expect(screen.getByText('RECONCILE — BY LOCATION')).toBeTruthy()
    expect(screen.getByText('RECONCILE — BY TENDER / MEDIA')).toBeTruthy()
    expect(screen.getByText(/HHH DOES NOT READ OR RECONSTRUCT THE SWIFTPOS GUI REPORT/)).toBeTruthy()

    // Initial call + three reconcile calls, all with the selected range and no refresh.
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(4))
    const reconcileUrls = fetchMock.mock.calls
      .slice(1)
      .map(([input]) => new URL(String(input), 'http://localhost'))
    expect(reconcileUrls.map((u) => u.searchParams.get('groupBy'))).toEqual([
      'day',
      'location',
      'media',
    ])
    for (const url of reconcileUrls) {
      expect(url.pathname).toBe('/api/admin/swiftpos/sales/report')
      expect(url.searchParams.get('from')).toBe('2026-12-14')
      expect(url.searchParams.get('to')).toBe('2026-12-15')
    }

    // Adjustments come from the same endpoint; a missing block is called out.
    expect(screen.getAllByText('$1010.00').length).toBe(2)
    expect(screen.getByText(/ADJUSTMENTS NOT REPORTED/)).toBeTruthy()
    expect(screen.getAllByText('MAIN BAR').length).toBeGreaterThan(0)
    expect(screen.getByText('EFTPOS')).toBeTruthy()
  })

  it('sorts temporal table rows chronologically when a merged response arrives out of order', async () => {
    const base = view()
    setupFetch({ body: view({ rows: [base.rows[1], base.rows[0]] }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(4)
    expect(rows[1].textContent).toContain('2026-12-14')
    expect(rows[2].textContent).toContain('2026-12-15')
  })

  it('hides the chart heading when the report has no rows', async () => {
    setupFetch({ body: view({ rows: [] }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText('NO SALES FOR THIS RANGE.')).toBeTruthy()
    expect(screen.queryByText(/GROSS BY DAY — CHART/)).toBeNull()
    expect(screen.queryByRole('img', { name: 'TEST VENUE — SALES BY DAY — GROSS CHART' })).toBeNull()
  })

  it('renders an all-zero adjustments block as present and reconciles to gross', async () => {
    setupFetch({ body: view({ adjustments: { gross: 0, net: 0, gst: 0 } }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText('HEADER ADJUSTMENTS — TIPS / ROUNDING')).toBeTruthy()
    expect(screen.queryByText(/HEADER ADJUSTMENTS NOT REPORTED/)).toBeNull()
    expect(screen.getByText('GROSS + ADJUSTMENTS')).toBeTruthy()
    expect(screen.getAllByText('$0.00').length).toBeGreaterThanOrEqual(3)
    expect(screen.getAllByText('$1000.00').length).toBeGreaterThanOrEqual(2)
  })

  it('suppresses the reconciled identity for row-summed totals and labels partial fan-out', async () => {
    setupFetch({
      body: view({
        totalsSource: 'ROWS',
        adjustments: { gross: 10, net: 10, gst: 0 },
        truncated: true,
        partial: true,
        complete: false,
      }),
    })
    const rowSummed = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getAllByText('+$10.00').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('GROSS + ADJUSTMENTS')).toBeNull()
    expect(screen.queryByText('$1010.00')).toBeNull()
    expect(
      screen.getByText(/HEADER ADJUSTMENTS CANNOT BE ADDED TO ROW-SUMMED OR RESTRICTED TOTALS/),
    ).toBeTruthy()
    rowSummed.unmount()

    setupFetch({
      body: view({
        totalsSource: 'VENDOR',
        partial: true,
        complete: false,
        adjustments: { gross: 10, net: 10, gst: 0 },
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('GROSS + ADJUSTMENTS')).toBeTruthy()
    expect(screen.getByText('$1010.00')).toBeTruthy()
    expect(
      screen.getByText(/PARTIAL — GROSS \+ ADJUSTMENTS COVERS THE SUCCESSFUL LOCATION CALLS ONLY/),
    ).toBeTruthy()
  })

  it('renders restricted-location warnings and the row-summed missing-adjustments note', async () => {
    setupFetch({
      body: view({
        groupBy: 'location',
        totalsSource: 'ROWS',
        adjustments: null,
        warnings: [
          'LOCATION ROWS AND TOTALS ARE LIMITED TO THE VENUE CONFIGURED LOCATIONS — HEADER ADJUSTMENTS CANNOT BE ATTRIBUTED TO THAT SUBSET.',
        ],
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — LOCATION')).toBeTruthy())

    expect(
      screen.getByText(/LOCATION ROWS AND TOTALS ARE LIMITED TO THE VENUE CONFIGURED LOCATIONS/),
    ).toBeTruthy()
    expect(screen.getByText(/HEADER ADJUSTMENTS NOT REPORTED/)).toBeTruthy()
    expect(screen.getByText(/ROW-SUMMED TOTALS/)).toBeTruthy()
    expect(screen.queryByText('GROSS + ADJUSTMENTS')).toBeNull()
  })

  it('suppresses the combined identity in reconcile sections for row-summed totals', async () => {
    setupFetch({
      body: view({
        totalsSource: 'ROWS',
        adjustments: { gross: 10, net: 10, gst: 0 },
        partial: true,
        complete: false,
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'RECONCILE' }))
    fireEvent.click(screen.getByText('↻ RUN RECONCILE'))
    await waitFor(() => expect(screen.getByText('RECONCILE — BY DAY')).toBeTruthy())

    expect(screen.queryByText('GROSS + ADJUSTMENTS')).toBeNull()
    expect(
      screen.getAllByText(/HEADER ADJUSTMENTS CANNOT BE ADDED TO ROW-SUMMED OR RESTRICTED TOTALS/),
    ).toHaveLength(3)
  })

  it('shows a single loading caption and clears loading when venueId becomes empty mid-load', async () => {
    let resolveResponse!: (res: Response) => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveResponse = resolve
        }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const { rerender } = render(<SalesReportClient venueId="v1" />)

    await waitFor(() => expect(screen.getByText(/LOADING SALES REPORT/)).toBeTruthy())
    expect(screen.getAllByText(/LOADING SALES REPORT/)).toHaveLength(1)
    expect(screen.queryByText(/PULLING SALES REPORT/)).toBeNull()

    rerender(<SalesReportClient venueId="" />)
    await waitFor(() => expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy())
    expect(screen.queryByText(/LOADING SALES REPORT/)).toBeNull()
    expect(screen.queryByText(/^LOADING$/)).toBeNull()

    resolveResponse({ ok: true, status: 200, json: async () => view() } as Response)
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shows hidden out-of-range day-row metadata and warning while keeping vendor totals (#578)', async () => {
    setupFetch({
      body: view({
        outsideRange: { count: 3, gross: 170 },
        warnings: [
          '3 DAY ROWS OUTSIDE 12-14..12-15 HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS USE RECEIPT TIME',
        ],
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText(/3 DAY ROWS OUTSIDE 12-14\.\.12-15 HIDDEN/)).toBeTruthy()
    const excluded = screen.getByText(/OUTSIDE RANGE HIDDEN:/)
    expect(excluded.textContent).toContain('3 DAY ROWS')
    expect(excluded.textContent).toContain('$170.00 GROSS')
    expect(excluded.textContent).toContain('TOTALS INCLUDE THEM')
    // Vendor totals still render unchanged.
    expect(screen.getAllByText('$1000.00').length).toBeGreaterThan(0)
  })

  it('hides the outside-range note when the response has no excluded rows', async () => {
    setupFetch({ body: view({ outsideRange: { count: 0, gross: 0 } }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.queryByText(/OUTSIDE RANGE HIDDEN/)).toBeNull()
  })

  it('shows a stale-selection hint when groupBy or locations change without running (#578)', async () => {
    const fetchMock = setupFetch({ body: view() })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.queryByText(/SELECTION CHANGED SINCE THIS REPORT/)).toBeNull()

    fireEvent.change(screen.getByLabelText('GROUP BY'), { target: { value: 'product' } })
    const hint = screen.getByText(/SELECTION CHANGED SINCE THIS REPORT/)
    expect(hint.textContent).toContain('2026-12-14 → 2026-12-15')
    expect(hint.textContent).toContain('PRESS RUN REPORT TO REFRESH')
    expect(fetchMock.mock.calls).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'MAIN BAR' }))
    expect(screen.getByText(/SELECTION CHANGED SINCE THIS REPORT/)).toBeTruthy()
    expect(fetchMock.mock.calls).toHaveLength(1)

    fireEvent.click(screen.getByText('↻ RUN REPORT'))
    await waitFor(() => expect(fetchMock.mock.calls).toHaveLength(2))
    await waitFor(() =>
      expect(screen.queryByText(/SELECTION CHANGED SINCE THIS REPORT/)).toBeNull(),
    )
    const runUrl = new URL(String(fetchMock.mock.calls[1][0]), 'http://localhost')
    expect(runUrl.searchParams.get('groupBy')).toBe('product')
    expect(runUrl.searchParams.getAll('location')).toEqual(['1'])
  })

  it('auto-runs when a date preset is clicked without pressing RUN REPORT (#578)', async () => {
    const fetchMock = setupFetch((url) => ({
      body: view({
        from: url.searchParams.get('from') ?? '2026-12-14',
        to: url.searchParams.get('to') ?? '2026-12-15',
      }),
    }))
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    const presets = screen.getByRole('group', { name: 'DATE PRESETS' })
    fireEvent.click(within(presets).getByRole('button', { name: 'LAST 30 DAYS' }))
    await waitFor(() => expect(fetchMock.mock.calls).toHaveLength(2))
    const runUrl = new URL(String(fetchMock.mock.calls[1][0]), 'http://localhost')
    expect(runUrl.searchParams.get('from')).toBe('2026-11-16')
    expect(runUrl.searchParams.get('to')).toBe('2026-12-15')
    expect(runUrl.searchParams.get('groupBy')).toBe('day')
    expect(runUrl.searchParams.has('refresh')).toBe(false)
    await waitFor(() =>
      expect(screen.queryByText(/SELECTION CHANGED SINCE THIS REPORT/)).toBeNull(),
    )
  })
})

describe('SalesReportClient — actual vs budget (#625)', () => {
  const budget = (
    days: Array<{ date: string; revenue: number; isWorkingDay?: boolean }>,
    from = '2026-12-14',
    to = '2026-12-15',
  ): SalesReportBudgetBlock =>
    buildSalesReportBudgetBlock({
      from,
      to,
      days: days.map((entry) => ({
        date: entry.date,
        isWorkingDay: entry.isWorkingDay ?? true,
        revenue: entry.revenue,
      })),
    })

  const NO_ACCESS: SalesReportBudgetBlock = { access: false, state: 'NO_ACCESS' }

  it('shows BUDGET / VARIANCE / ACHIEVED % columns, totals and the chart budget overlay on a day report', async () => {
    setupFetch({
      body: view({
        budget: budget([
          { date: '2026-12-14', revenue: 500 },
          { date: '2026-12-15', revenue: 800 },
        ]),
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    const table = screen.getByRole('table')
    for (const head of ['BUDGET', 'VARIANCE', 'ACHIEVED %']) {
      expect(within(table).getByText(head)).toBeTruthy()
    }
    const day1 = within(table).getByText('2026-12-14').closest('tr')
    expect(day1?.textContent).toContain('$600.00')
    expect(day1?.textContent).toContain('$500.00')
    expect(day1?.textContent).toContain('+$100.00')
    expect(day1?.textContent).toContain('120.0%')
    const day2 = within(table).getByText('2026-12-15').closest('tr')
    expect(day2?.textContent).toContain('$400.00')
    expect(day2?.textContent).toContain('$800.00')
    expect(day2?.textContent).toContain('-$400.00')
    expect(day2?.textContent).toContain('50.0%')
    const total = within(table).getByText('TOTAL').closest('tr')
    expect(total?.textContent).toContain('$1300.00')
    expect(total?.textContent).toContain('-$300.00')
    expect(total?.textContent).toContain('76.9%')

    expect(screen.getByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeTruthy()
    const chart = screen.getByRole('img', { name: 'TEST VENUE — SALES BY DAY — GROSS CHART' })
    expect(chart.querySelector('g[data-budget-line="true"]')).not.toBeNull()
    expect(
      Array.from(chart.querySelectorAll('g[data-budget-line="true"] circle')).map((node) =>
        node.getAttribute('data-budget'),
      ),
    ).toEqual(['500', '800'])
    expect(screen.queryByText(/BUDGET IS VENUE-WIDE/)).toBeNull()
  })

  it('caves the venue-wide budget under an explicit location filter or configured auto-scope', async () => {
    const setup = (overrides: Partial<SalesReportView>) =>
      setupFetch({
        body: view({
          budget: budget([{ date: '2026-12-14', revenue: 500 }]),
          ...overrides,
        }),
      })

    setup({
      appliedLocations: [1],
      locationScope: { source: 'EXPLICIT', locations: [1] },
    })
    const explicit = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION')).toBeTruthy()
    explicit.unmount()

    setup({
      appliedLocations: [],
      locationScope: { source: 'CONFIGURED', locations: [1] },
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('BUDGET IS VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION')).toBeTruthy()
  })

  it('shows — for missing budget days, excludes them from the total and shows the caveat', async () => {
    setupFetch({
      body: view({
        budget: budget([{ date: '2026-12-14', revenue: 500 }]),
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(
      screen.getByText(
        'BUDGET MISSING FOR 1 DAY — EXCLUDED FROM THE RANGE TOTAL, NEVER EXTRAPOLATED.',
      ),
    ).toBeTruthy()
    const table = screen.getByRole('table')
    const day2 = within(table).getByText('2026-12-15').closest('tr')
    expect(day2?.textContent).toContain('$400.00')
    expect(day2?.textContent?.match(/—/g)?.length).toBeGreaterThanOrEqual(3)
    const total = within(table).getByText('TOTAL').closest('tr')
    expect(total?.textContent).toContain('$500.00')
    expect(total?.textContent).toContain('+$500.00')
    expect(total?.textContent).toContain('200.0%')
    expect(
      document.querySelectorAll('g[data-budget-line="true"] circle'),
    ).toHaveLength(1)
  })

  it('renders the ZERO_BUDGET, NO_BUDGET and NO_ACCESS states with widget-matching copy', async () => {
    setupFetch({
      body: view({
        budget: budget([
          { date: '2026-12-14', revenue: 0 },
          { date: '2026-12-15', revenue: 0 },
        ]),
      }),
    })
    const zero = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('ZERO BUDGET FOR THIS RANGE — NO ACHIEVED % TO COMPARE.')).toBeTruthy()
    const zeroTable = screen.getByRole('table')
    expect(within(zeroTable).getByText('BUDGET')).toBeTruthy()
    const zeroRow = within(zeroTable).getByText('2026-12-14').closest('tr')
    expect(zeroRow?.textContent).toContain('$0.00')
    expect(zeroRow?.textContent?.match(/—/g)?.length).toBeGreaterThanOrEqual(1)
    zero.unmount()

    setupFetch({
      body: view({
        budget: {
          access: true,
          state: 'NO_BUDGET',
          from: '2026-12-14',
          to: '2026-12-15',
          total: null,
          missingDayCount: 2,
          days: [
            { date: '2026-12-14', amount: null, closed: false },
            { date: '2026-12-15', amount: null, closed: false },
          ],
        },
      }),
    })
    const none = render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('NO BUDGET SET FOR THIS RANGE.')).toBeTruthy()
    expect(within(screen.getByRole('table')).queryByText('BUDGET')).toBeNull()
    none.unmount()

    setupFetch({ body: view({ budget: NO_ACCESS }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
    expect(screen.getByText('NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.')).toBeTruthy()
    expect(within(screen.getByRole('table')).queryByText('BUDGET')).toBeNull()
    expect(screen.queryByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeNull()
  })

  it('gives RECONCILE → BY DAY the budget columns from the same endpoint without an extra fetch', async () => {
    const fetchMock = setupFetch((url) => {
      const groupBy = url.searchParams.get('groupBy') ?? 'day'
      return {
        body: view({
          groupBy,
          ...(groupBy === 'day'
            ? {
                budget: budget([
                  { date: '2026-12-14', revenue: 500 },
                  { date: '2026-12-15', revenue: 800 },
                ]),
              }
            : {}),
        }),
      }
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'RECONCILE' }))
    fireEvent.click(screen.getByText('↻ RUN RECONCILE'))
    await waitFor(() => expect(screen.getByText('RECONCILE — BY DAY')).toBeTruthy())
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(4))

    const tables = screen.getAllByRole('table')
    const dayTables = tables.filter((table) => within(table).queryByText('BUDGET'))
    expect(dayTables).toHaveLength(1)
    expect(within(dayTables[0]).getByText('VARIANCE')).toBeTruthy()
    expect(within(dayTables[0]).getByText('ACHIEVED %')).toBeTruthy()
  })

  it('BUDGET view forces groupBy=day, shows the range summary, full calendar grid and chart', async () => {
    const budgetBlock = budget(
      [
        { date: '2026-12-14', revenue: 500 },
        { date: '2026-12-16', revenue: 0, isWorkingDay: false },
        { date: '2026-12-17', revenue: 300 },
      ],
      '2026-12-14',
      '2026-12-17',
    )
    const fetchMock = setupFetch(() => ({
      body: view({
        from: '2026-12-14',
        to: '2026-12-17',
        budget: budgetBlock,
      }),
    }))
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'BUDGET' }))
    expect(
      screen.getByText('RUN BUDGET TO LOAD ACTUAL VS BUDGET BY DAY FOR THE SELECTED RANGE.'),
    ).toBeTruthy()
    fireEvent.change(screen.getByLabelText('GROUP BY'), { target: { value: 'product' } })
    fireEvent.click(screen.getByText('↻ RUN BUDGET'))
    await waitFor(() => expect(screen.getByText('BUDGET — ACTUAL VS BUDGET BY DAY')).toBeTruthy())

    const budgetUrl = new URL(String(fetchMock.mock.calls[1][0]), 'http://localhost')
    expect(budgetUrl.searchParams.get('groupBy')).toBe('day')
    expect(budgetUrl.searchParams.get('from')).toBe('2026-12-14')
    expect(budgetUrl.searchParams.get('to')).toBe('2026-12-17')

    // Range summary: budget $800 (missing day 15 excluded), actual $1000, variance +$200.
    expect(screen.getByText('$800.00')).toBeTruthy()
    expect(screen.getAllByText('$1000.00').length).toBeGreaterThan(0)
    expect(screen.getByText('+$200.00')).toBeTruthy()
    expect(screen.getByText('125.0%')).toBeTruthy()
    expect(
      screen.getByText(
        'BUDGET MISSING FOR 1 DAY — EXCLUDED FROM THE RANGE TOTAL, NEVER EXTRAPOLATED.',
      ),
    ).toBeTruthy()

    const gridRows = document.querySelectorAll('tr[data-date]')
    expect(gridRows).toHaveLength(4)
    const byDate = (date: string) =>
      document.querySelector(`tr[data-date="${date}"]`) as HTMLElement
    expect(byDate('2026-12-14').textContent).toContain('$600.00')
    expect(byDate('2026-12-14').textContent).toContain('$500.00')
    expect(byDate('2026-12-14').textContent).toContain('+$100.00')
    expect(byDate('2026-12-14').textContent).toContain('120.0%')
    expect(byDate('2026-12-15').textContent).toContain('$400.00')
    expect(byDate('2026-12-15').textContent).toContain('—')
    expect(byDate('2026-12-16').textContent).toContain('CLOSED')
    expect(byDate('2026-12-16').textContent).toContain('$0.00')
    expect(byDate('2026-12-17').textContent).toContain('$0.00')
    expect(byDate('2026-12-17').textContent).toContain('$300.00')
    expect(byDate('2026-12-17').textContent).toContain('-$300.00')
    expect(byDate('2026-12-17').textContent).toContain('0.0%')

    expect(screen.getByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeTruthy()
    expect(screen.getByText('ACTUAL VS BUDGET — DAY BY DAY (4)')).toBeTruthy()
    expect(screen.getByText('ACTUAL VS BUDGET BY DAY — CHART')).toBeTruthy()
  })

  it('BUDGET view mirrors the NO_ACCESS, NO_BUDGET and ZERO_BUDGET states', async () => {
    const runBudgetView = async (budgetValue: SalesReportBudgetBlock) => {
      setupFetch({ body: view({ budget: budgetValue }) })
      const rendered = render(<SalesReportClient venueId="v1" />)
      await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'BUDGET' }))
      fireEvent.click(screen.getByText('↻ RUN BUDGET'))
      await waitFor(() => expect(screen.getByText('BUDGET — ACTUAL VS BUDGET BY DAY')).toBeTruthy())
      return rendered
    }

    const noAccess = await runBudgetView(NO_ACCESS)
    expect(screen.getByText('NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.')).toBeTruthy()
    expect(document.querySelectorAll('tr[data-date]')).toHaveLength(0)
    noAccess.unmount()

    const noBudget = await runBudgetView({
      access: true,
      state: 'NO_BUDGET',
      from: '2026-12-14',
      to: '2026-12-15',
      total: null,
      missingDayCount: 2,
      days: [
        { date: '2026-12-14', amount: null, closed: false },
        { date: '2026-12-15', amount: null, closed: false },
      ],
    })
    expect(screen.getByText('NO BUDGET SET FOR THIS RANGE.')).toBeTruthy()
    expect(document.querySelectorAll('tr[data-date]')).toHaveLength(2)
    expect(screen.queryByText('DASHED LINE — DAILY BUDGET (GST INCL)')).toBeNull()
    noBudget.unmount()

    const zero = await runBudgetView(
      budget([
        { date: '2026-12-14', revenue: 0 },
        { date: '2026-12-15', revenue: 0 },
      ]),
    )
    expect(screen.getByText('ZERO BUDGET FOR THIS RANGE — NO ACHIEVED % TO COMPARE.')).toBeTruthy()
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(0)
    zero.unmount()
  })

  it('hints at the BUDGET view on non-day chart groupBys', async () => {
    setupFetch({
      body: view({
        groupBy: 'product',
        rows: [
          {
            key: 'p1',
            label: 'COFFEE',
            gross: 600,
            net: 521.74,
            gst: 78.26,
            receipts: 12,
            qty: 24,
            avg: 50,
          },
        ],
        budget: undefined,
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — PRODUCT')).toBeTruthy())
    expect(
      screen.getByText(
        'BUDGET COMPARISON IS DAY-BY-DAY — USE THE BUDGET VIEW FOR DAILY ACTUAL VS BUDGET.',
      ),
    ).toBeTruthy()
    expect(within(screen.getByRole('table')).queryByText('BUDGET')).toBeNull()
  })
})

describe('SalesReportClient — discounts + promotion pricing (#671)', () => {
  it('renders the applied-discount buckets and promotion pricing summary without changing totals', async () => {
    setupFetch({
      body: view({
        discounts: [
          { kind: 'discount', id: 11, lines: 4, receipts: 3, amount: 12.5 },
          { kind: 'mixmatch', id: 2, lines: 6, receipts: 3, amount: 45 },
          { kind: 'promotion', id: 18, lines: 12, receipts: 8, amount: 45 },
        ],
        promotionPricing: { lines: 12, actualGross: 180, standardGross: 225, discount: 45 },
      }),
    })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText('DISCOUNTS & PROMOTION PRICING')).toBeTruthy()
    expect(screen.getByText('PROMO LINES')).toBeTruthy()
    expect(screen.getByText('PROMOTION DISCOUNT (EST.)')).toBeTruthy()
    expect(screen.getByText('PROMOTION #18')).toBeTruthy()
    expect(screen.getByText('DISCOUNT #11')).toBeTruthy()
    expect(screen.getByText('MIX & MATCH #2')).toBeTruthy()
    expect(screen.getAllByText('+$45.00').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('+$12.50')).toBeTruthy()
    expect(screen.getAllByText(/NOT SUBTRACTED AGAIN/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(/DISCOUNT ROWS DO NOT DRAW STOCK/).length).toBeGreaterThanOrEqual(1)
  })

  it('shows the honest not-reported copy when the blocks are absent (older build)', async () => {
    setupFetch({ body: view({ discounts: null, promotionPricing: null }) })
    render(<SalesReportClient venueId="v1" />)
    await waitFor(() => expect(screen.getByText('SALES REPORT — DAY')).toBeTruthy())

    expect(screen.getByText('DISCOUNTS & PROMOTION PRICING')).toBeTruthy()
    expect(screen.getByText(/DISCOUNTS \/ PROMOTION PRICING NOT REPORTED/)).toBeTruthy()
  })
})
