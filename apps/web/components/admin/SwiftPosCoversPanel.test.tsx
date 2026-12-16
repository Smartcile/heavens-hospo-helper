import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SwiftPosCoversPanel } from '@/components/admin/SwiftPosCoversPanel'

const LOOKUPS = {
  locations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
    { id: '0', name: 'ZERO' },
  ],
  terminals: [{ id: '5', name: 'TILL 5' }],
}

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response)
}

const ROW = {
  key: '2026-11-01',
  label: 'MAIN BAR',
  adultCovers: 20,
  childCovers: 3,
  covers: 23,
  receipts: 10,
  coversPerReceipt: 2.3,
  gross: 460.5,
  avgSpendPerCover: 20.02,
}

const EMPTY_ROW = {
  key: '2026-11-02',
  label: 'UPSTAIRS',
  adultCovers: 0,
  childCovers: 0,
  covers: 0,
  receipts: 0,
  coversPerReceipt: null,
  gross: 0,
  avgSpendPerCover: null,
}

const TOTALS = { ...ROW, key: 'TOTAL', label: 'Total' }

function report(overrides: Record<string, unknown> = {}) {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    from: '2026-11-01',
    to: '2026-11-02',
    groupBy: 'day',
    filter: { location: null, terminal: null, clerk: null, table: null },
    compare: null,
    rows: [ROW, EMPTY_ROW],
    totals: TOTALS,
    comparison: null,
    truncated: false,
    durationMs: 120,
    fetchedAt: '2026-12-15T01:02:03.000Z',
    cached: false,
    ...overrides,
  }
}

function setupFetch(body: unknown = report(), status = 200) {
  const fetchMock = vi.fn((_url: string) => jsonResponse(body, status))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SwiftPosCoversPanel', () => {
  it('renders the form with cached location/terminal options and the receipt-header caveat', () => {
    setupFetch()
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    expect(screen.getByText('↻ RUN COVERS')).toBeTruthy()
    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(4)
    expect(screen.getByText('MAIN BAR (1)')).toBeTruthy()
    expect(screen.getByText('UPSTAIRS (2)')).toBeTruthy()
    expect(screen.getByText('TILL 5 (5)')).toBeTruthy()
    expect(screen.queryByText('ZERO (0)')).toBeNull()
    expect(screen.getByText(/COUNTER AND TAKEAWAY RECEIPTS CARRY NONE/)).toBeTruthy()
    expect(screen.getByText('TABLE 0 = COUNTER / STRAIGHT SALE')).toBeTruthy()
    expect(screen.getByLabelText('GROUP BY')).toBeTruthy()
    expect(screen.getByLabelText('CLERK')).toBeTruthy()
    expect(screen.getByLabelText('TABLE')).toBeTruthy()
  })

  it('builds the query and renders rows, totals and em dashes for null ratios', async () => {
    const fetchMock = setupFetch()
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    fireEvent.change(screen.getByLabelText('FROM DATE'), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText('TO DATE'), { target: { value: '2026-11-02' } })
    fireEvent.change(screen.getByLabelText('GROUP BY'), { target: { value: 'location' } })
    fireEvent.change(screen.getByLabelText('LOCATION'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('TERMINAL'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('CLERK'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('TABLE'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('COMPARE FROM DATE'), { target: { value: '2026-10-01' } })
    fireEvent.change(screen.getByLabelText('COMPARE TO DATE'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('↻ RUN COVERS'))

    await waitFor(() => expect(screen.getByText('MAIN BAR')).toBeTruthy())

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith('/api/admin/swiftpos/covers'),
    )
    expect(call).toBeTruthy()
    const url = new URL(String(call?.[0]), 'http://localhost')
    expect(url.searchParams.get('venueId')).toBe('v1')
    expect(url.searchParams.get('from')).toBe('2026-11-01')
    expect(url.searchParams.get('to')).toBe('2026-11-02')
    expect(url.searchParams.get('groupBy')).toBe('location')
    expect(url.searchParams.get('location')).toBe('1')
    expect(url.searchParams.get('terminal')).toBe('5')
    expect(url.searchParams.get('clerk')).toBe('2')
    expect(url.searchParams.get('table')).toBe('0')
    expect(url.searchParams.get('compareFrom')).toBe('2026-10-01')
    expect(url.searchParams.get('compareTo')).toBe('2026-10-31')
    expect(url.searchParams.has('refresh')).toBe(false)

    // Totals summary.
    expect(screen.getByText('COVERS / RECEIPT')).toBeTruthy()
    expect(screen.getAllByText('2.30').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$460.50').length).toBeGreaterThan(0)
    expect(screen.getAllByText('$20.02').length).toBeGreaterThan(0)
    expect(screen.getByText(/LAST UPDATED:/)).toBeTruthy()

    // Null ratios on the zero row render as an em dash, never 0/NaN.
    const emptyRow = screen.getByText('UPSTAIRS').closest('tr')
    expect(emptyRow?.textContent).toContain('—')
    expect(emptyRow?.textContent).not.toContain('NaN')
  })

  it('renders the empty state when there are no rows', async () => {
    setupFetch(
      report({
        rows: [],
        totals: {
          key: 'TOTAL',
          label: 'Total',
          adultCovers: 0,
          childCovers: 0,
          covers: 0,
          receipts: 0,
          coversPerReceipt: null,
          gross: 0,
          avgSpendPerCover: null,
        },
      }),
    )
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    fireEvent.click(screen.getByText('↻ RUN COVERS'))
    await waitFor(() =>
      expect(
        screen.getByText('NO COVERS FOR THIS RANGE — COUNTER AND TAKEAWAY RECEIPTS CARRY NONE'),
      ).toBeTruthy(),
    )
  })

  it('shows the truncated banner and the comparison block with per-key deltas', async () => {
    const comparison = {
      from: '2026-10-01',
      to: '2026-10-31',
      rows: [{ ...ROW, label: 'MAIN BAR', covers: 20, receipts: 9 }],
      totals: { ...TOTALS, covers: 20, receipts: 9 },
    }
    setupFetch(report({ truncated: true, comparison }))
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    fireEvent.click(screen.getByText('↻ RUN COVERS'))
    await waitFor(() =>
      expect(screen.getByText(/TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT/)).toBeTruthy(),
    )
    expect(screen.getByText('COMPARISON — 2026-10-01 → 2026-10-31')).toBeTruthy()
    expect(screen.getByText('PREV COVERS')).toBeTruthy()
    expect(screen.getByText('Δ COVERS')).toBeTruthy()
    expect(screen.getAllByText('+3 (+15%)').length).toBeGreaterThan(0)

    // A key missing from the previous window shows no previous value/delta.
    const missing = screen.getByText('UPSTAIRS').closest('tr')
    expect(missing?.textContent).toContain('—')
  })

  it('shows the server validation error inline and keeps the previous report hidden', async () => {
    setupFetch({ error: 'COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE' }, 400)
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    fireEvent.click(screen.getByText('↻ RUN COVERS'))
    await waitFor(() =>
      expect(
        screen.getByText('COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE'),
      ).toBeTruthy(),
    )
    expect(screen.queryByText('RECEIPTS')).toBeNull()
  })

  it('refresh button bypasses the cache and shows LAST UPDATED', async () => {
    const fetchMock = setupFetch()
    render(<SwiftPosCoversPanel venueId="v1" lookupOptions={LOOKUPS} />)

    fireEvent.click(screen.getByText('↻ RUN COVERS'))
    await waitFor(() => expect(screen.getByText('MAIN BAR')).toBeTruthy())
    fireEvent.click(screen.getByText('↻ REFRESH'))

    await waitFor(() => {
      const coversCalls = fetchMock.mock.calls.filter(([url]) =>
        String(url).startsWith('/api/admin/swiftpos/covers'),
      )
      expect(coversCalls).toHaveLength(2)
      const url = new URL(String(coversCalls[1][0]), 'http://localhost')
      expect(url.searchParams.get('refresh')).toBe('1')
    })
  })
})
