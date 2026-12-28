import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { SwiftPosSalesWidget } from '@/components/admin/SwiftPosSalesWidget'
import type {
  SwiftPosSalesSummaryAllVenuesView,
  SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'
import type { PendingSalesSummary } from '@/lib/swiftpos-pending-sales'
import { WIDGET_HELP } from '@/lib/widget-help'

function view(overrides: Partial<SwiftPosSalesSummaryView> = {}): SwiftPosSalesSummaryView {
  return {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    sharedFrom: null,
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
    expect(screen.getByRole('link', { name: 'SALES REPORT →' }).getAttribute('href')).toBe(
      '/admin/sales',
    )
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

  it('renders the shared-filter caption and uses server-applied rows/totals directly (#443)', () => {
    renderOk(
      {
        appliedLocations: [2],
        rows: [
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
        totals: { gross: 400, net: 347.83, gst: 52.17, receipts: 8, qty: 10, avg: 50 },
      },
      { selectedLocations: ['2'], locationLabel: 'UPSTAIRS' },
    )

    expect(screen.getByText('SALES: UPSTAIRS')).toBeTruthy()
    expect(screen.getAllByText(/\$400\.00/).length).toBe(2)
    expect(screen.queryByText(/\$600\.00/)).toBeNull()
    // The shared filter bar owns the chips — the widget has no ALL chip.
    expect(screen.queryByRole('button', { name: 'ALL' })).toBeNull()
  })

  it('falls back to client-side filtering for legacy payloads without appliedLocations', () => {
    renderOk({}, { selectedLocations: ['2'] })
    expect(screen.queryByText(/\$600\.00/)).toBeNull()
    expect(screen.getAllByText(/\$400\.00/).length).toBe(2)
    expect(screen.queryByText('$5000.00')).toBeNull()
  })

  it('keeps today’s rendering when no location is selected', () => {
    renderOk()
    expect(screen.queryByText(/^SALES:/)).toBeNull()
    expect(screen.getByText('$5000.00')).toBeTruthy()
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

  it('opens the plain-English explanations for the sales metrics (#497)', () => {
    renderOk()

    for (const name of [
      'WHAT IS GROSS (GST INCL)?',
      'WHAT IS NET?',
      'WHAT IS RECEIPTS?',
      'WHAT IS AVG?',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }

    const button = screen.getByRole('button', { name: 'WHAT IS AVG?' })
    fireEvent.click(button)
    const tip = screen.getByRole('tooltip')
    expect(tip.id).toBe(button.getAttribute('aria-controls'))
    expect(tip.textContent).toContain(WIDGET_HELP['SALES_PACE.AVG'].body)
  })
})

describe('SwiftPosSalesWidget — master-group attribution captions (#552)', () => {
  it('shows the attributed caption when applied', () => {
    renderOk({
      masterGroupAttribution: { configured: true, applied: true, reason: null },
    })
    expect(screen.getByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeTruthy()
    expect(screen.queryByText(/MASTER GROUP ATTRIBUTION NOT APPLIED/)).toBeNull()
  })

  it('shows a visible not-applied warning when an old build ignores the map', () => {
    renderOk({
      masterGroupAttribution: {
        configured: true,
        applied: false,
        reason:
          'SWIFTDOSNET DID NOT CONFIRM MASTER-GROUP ATTRIBUTION — AN OLD BUILD IGNORES THE ATTRIBUTE PARAMETER; SHOWING POS-LOCATION SALES.',
      },
    })
    expect(
      screen.getByText(
        'MASTER GROUP ATTRIBUTION NOT APPLIED — SWIFTDOSNET DID NOT CONFIRM MASTER-GROUP ATTRIBUTION — AN OLD BUILD IGNORES THE ATTRIBUTE PARAMETER; SHOWING POS-LOCATION SALES.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeNull()
  })

  it('warns about ignored name-only keys when numeric attribution is applied', () => {
    renderOk({
      masterGroupAttribution: {
        configured: true,
        applied: true,
        reason: null,
        ignoredMasterGroupKeys: ['FOOD'],
      },
    })
    expect(screen.getByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeTruthy()
    expect(
      screen.getByText(
        'NAME-ONLY MASTER GROUP KEYS CANNOT BE SENT TO SWIFTDOSNET (FOOD) — THOSE SALES FALL BACK TO THEIR POS LOCATION.',
      ),
    ).toBeTruthy()
  })

  it('shows per-venue attribution notes in ALL VENUES', () => {
    const base = view({
      venueId: 'v1',
      venueName: 'VENUE ONE',
      fetchedAt: '2026-12-15T01:01:00.000Z',
      rows: [],
      masterGroupAttribution: { configured: true, applied: true, reason: null },
    })
    render(
      <SwiftPosSalesWidget
        result={{
          status: 'ALL_VENUES',
          view: {
            generatedAt: '2026-12-15T01:10:00.000Z',
            refreshMinutes: 5,
            appliedLocations: [],
            venues: [{ state: 'OK', sharedFrom: null, view: base }],
            totals: base.totals,
            partial: false,
            complete: true,
            truncated: false,
          },
        }}
        lastUpdatedAt={new Date(2026, 11, 15, 1, 10).getTime()}
      />,
    )
    expect(screen.getByText('SALES ATTRIBUTED BY MASTER GROUP')).toBeTruthy()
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

describe('SwiftPosSalesWidget — ALL VENUES (#494)', () => {
  function venueView(venueId: string, venueName: string, overrides: Partial<SwiftPosSalesSummaryView> = {}) {
    return view({
      venueId,
      venueName,
      fetchedAt: '2026-12-15T01:01:00.000Z',
      rows: [],
      ...overrides,
    })
  }

  function allVenuesView(
    overrides: Partial<SwiftPosSalesSummaryAllVenuesView> = {},
  ): SwiftPosSalesSummaryAllVenuesView {
    return {
      generatedAt: '2026-12-15T01:10:00.000Z',
      refreshMinutes: 5,
      appliedLocations: [],
      venues: [
        {
          state: 'OK',
          sharedFrom: null,
          view: venueView('v1', 'VENUE ONE', {
            fetchedAt: '2026-12-15T01:01:00.000Z',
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
            ],
            totals: { gross: 5000, net: 4347.83, gst: 652.17, receipts: 100, qty: 120, avg: 50 },
          }),
        },
        {
          state: 'OK',
          sharedFrom: 'SOURCE VENUE',
          view: venueView('v2', 'VENUE TWO', {
            date: '2026-12-16',
            fetchedAt: '2026-12-15T01:02:00.000Z',
            rows: [],
            totals: { gross: 4000, net: 3478.26, gst: 521.74, receipts: 80, qty: 100, avg: 50 },
          }),
        },
        {
          state: 'ERROR',
          venueId: 'v3',
          venueName: 'VENUE THREE',
          sharedFrom: null,
          error: 'COULD NOT REACH SWIFTDOSNET',
        },
        {
          state: 'NO_ACCESS',
          venueId: 'v4',
          venueName: 'VENUE FOUR',
          sharedFrom: null,
          error: 'NO ACCESS',
        },
      ],
      totals: { gross: 9000, net: 7826.09, gst: 1173.91, receipts: 180, qty: 220, avg: 50 },
      partial: true,
      complete: false,
      truncated: false,
      ...overrides,
    }
  }

  it('renders per-venue blocks, a combined total strip, shared badge and failed/denied rows', () => {
    render(
      <SwiftPosSalesWidget
        result={{ status: 'ALL_VENUES', view: allVenuesView() }}
        lastUpdatedAt={new Date(2026, 11, 15, 1, 10).getTime()}
        locationLabel="MAIN BAR"
      />,
    )

    expect(screen.getByText('SALES TODAY — BY LOCATION')).toBeTruthy()
    // Oldest fetchedAt across venues (01:01 UTC) with the first OK venue timezone.
    expect(screen.getByText('LAST UPDATED 01:01')).toBeTruthy()
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText('SALES: MAIN BAR')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')).toBeTruthy()
    expect(screen.getByText('$9000.00')).toBeTruthy()
    expect(screen.getByText('$7826.09')).toBeTruthy()
    expect(screen.getAllByText('VENUE ONE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('VENUE TWO').length).toBeGreaterThan(0)
    expect(screen.getByText('SHARED FROM SOURCE VENUE')).toBeTruthy()
    expect(screen.getByText('MAIN BAR')).toBeTruthy()
    expect(screen.getByText(/SUBTOTAL \$5000\.00 GROSS/)).toBeTruthy()
    expect(screen.getByText('NO SALES RECORDED FOR THIS TRADING DAY.')).toBeTruthy()
    // A differing local date is shown on its venue block.
    expect(screen.getByText(/2026-12-16/)).toBeTruthy()
    expect(screen.getByText('NO ACCESS — VENUE FOUR')).toBeTruthy()
    expect(screen.getByText('VENUE THREE')).toBeTruthy()
    expect(screen.getByText('UNAVAILABLE — COULD NOT REACH SWIFTDOSNET')).toBeTruthy()
  })

  it('shows COMPLETE and a combined total when every venue is OK', () => {
    const base = allVenuesView()
    const view2 = allVenuesView({
      venues: base.venues.slice(0, 2),
      partial: false,
      complete: true,
    })
    render(
      <SwiftPosSalesWidget
        result={{ status: 'ALL_VENUES', view: view2 }}
        lastUpdatedAt={new Date(2026, 11, 15, 1, 10).getTime()}
      />,
    )
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('COMBINED TOTAL — ALL VENUES')).toBeTruthy()
    expect(screen.queryByText(/PARTIAL TOTAL/)).toBeNull()
    expect(screen.getByText('SHARED FROM SOURCE VENUE')).toBeTruthy()
  })

  it('renders empty and all-denied breakdowns safely', () => {
    const { rerender } = render(
      <SwiftPosSalesWidget
        result={{ status: 'ALL_VENUES', view: allVenuesView({ venues: [], totals: { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0, avg: null }, partial: false, complete: true }) }}
      />,
    )
    expect(screen.getByText('NO VENUES AVAILABLE.')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()

    rerender(
      <SwiftPosSalesWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({
            venues: [
              { state: 'NO_ACCESS', venueId: 'v3', venueName: 'VENUE THREE', sharedFrom: null, error: 'NO ACCESS' },
            ],
            totals: { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0, avg: null },
            partial: true,
            complete: false,
          }),
        }}
      />,
    )
    expect(screen.getByText('NO ACCESS — VENUE THREE')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 1 VENUE UNAVAILABLE')).toBeTruthy()
  })

  it('keeps the single-venue OK rendering unchanged', () => {
    renderOk()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.queryByText('COMBINED TOTAL — ALL VENUES')).toBeNull()
  })
})

function pendingSales(overrides: Partial<PendingSalesSummary> = {}): PendingSalesSummary {
  return {
    available: true,
    tradingDay: { date: '2026-12-15', start: '06:00' },
    total: 150.5,
    tableCount: 2,
    excludedTotal: 20,
    excludedTableCount: 1,
    excludedTableNumbers: ['12'],
    noLocationCount: 0,
    tables: [
      {
        transactionId: 1,
        tableKey: '1:T:5',
        tableNumber: 5,
        tableName: 'SMITH',
        label: 'TABLE 5 · SMITH',
        locationNumber: 1,
        locationName: 'MAIN BAR',
        opened: '2026-12-15 18:00:00',
        covers: 2,
        clerk: 'Jane',
        todayValue: 150.5,
        excluded: false,
        ticketCount: 2,
      },
      {
        transactionId: 2,
        tableKey: '1:T:12',
        tableNumber: 12,
        tableName: 'STAFF',
        label: 'TABLE 12 · STAFF',
        locationNumber: 2,
        locationName: null,
        opened: '2026-12-14 22:15:00',
        covers: 0,
        clerk: 'Staff',
        todayValue: 20,
        excluded: true,
        ticketCount: 1,
      },
    ],
    fetchedAt: '2026-12-15T01:00:00.000Z',
    freshness: {
      level: 'LIVE',
      vendorState: 'fresh',
      checkedAt: '2026-12-15T01:00:00Z',
      lastSuccessAt: '2026-12-15T00:59:00Z',
      message: 'SYNCED 1 MIN AGO',
    },
    ...overrides,
  }
}

describe('SwiftPosSalesWidget — PENDING SALES (#558/#628)', () => {
  it('renders a separate PENDING SALES block, expandable breakdown and excluded group', () => {
    renderOk({ pendingSales: pendingSales() })

    expect(screen.getByText('PENDING SALES')).toBeTruthy()
    expect(screen.getByText('$150.50')).toBeTruthy()
    expect(screen.getByText("2 TABLES WITH TODAY'S ITEMS")).toBeTruthy()
    expect(
      screen.getByText("TODAY'S ITEMS SINCE 06:00 · TRADING DAY 2026-12-15"),
    ).toBeTruthy()
    expect(
      screen.getByText(
        "TODAY'S ITEMS ON OPEN TABLES — UNFINALISED · NOT INCLUDED IN SALES ABOVE · MAY STILL RECEIVE DISCOUNTS",
      ),
    ).toBeTruthy()
    expect(screen.getByText('POS-LOCATION ONLY — NOT MASTER-GROUP ATTRIBUTED')).toBeTruthy()
    // Finalised totals are unchanged and separate.
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()

    // Breakdown is collapsed until expanded.
    expect(screen.queryByText('TABLE 5 · SMITH')).toBeNull()
    const toggle = screen.getByRole('button', { name: "VIEW 2 TABLES WITH TODAY'S ITEMS" })
    fireEvent.click(toggle)
    expect(screen.getByText('TABLE 5 · SMITH')).toBeTruthy()
    expect(screen.getByText(/2 TICKETS/)).toBeTruthy()
    expect(screen.getByText(/MAIN BAR · OPENED 2026-12-15 18:00/)).toBeTruthy()
    // Excluded table is visibly grouped separately with badge + subtotal.
    expect(screen.getByText('EXCLUDED (1) — $20.00')).toBeTruthy()
    expect(screen.getByText('EXCLUDED')).toBeTruthy()
    expect(screen.getByText('TABLE 12 · STAFF')).toBeTruthy()
    expect(screen.getByText(/LOCATION 2 · OPENED 2026-12-14 22:15/)).toBeTruthy()
    expect(screen.queryByText('PENDING SALES MAY BE STALE — SYNCED 1 MIN AGO')).toBeNull()
  })

  it('shows the empty state when no open table has today items', () => {
    renderOk({
      pendingSales: pendingSales({
        total: 0,
        tableCount: 0,
        excludedTotal: 0,
        excludedTableCount: 0,
        tables: [],
      }),
    })
    expect(screen.getByText("0 TABLES WITH TODAY'S ITEMS")).toBeTruthy()
    expect(screen.getByText("NO OPEN TABLES WITH TODAY'S ITEMS.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: /VIEW/ })).toBeNull()
  })

  it('omits the day caption for a legacy pending block without tradingDay', () => {
    renderOk({ pendingSales: pendingSales({ tradingDay: undefined }) })
    expect(screen.queryByText(/TODAY'S ITEMS SINCE 06:00/)).toBeNull()
    expect(
      screen.getByText(
        "TODAY'S ITEMS ON OPEN TABLES — UNFINALISED · NOT INCLUDED IN SALES ABOVE · MAY STILL RECEIVE DISCOUNTS",
      ),
    ).toBeTruthy()
  })

  it('notes open tables with today items and no POS location when a scope is active', () => {
    renderOk({ pendingSales: pendingSales({ noLocationCount: 1 }) })
    expect(
      screen.getByText(
        "1 TABLE WITH TODAY'S ITEMS HAS NO POS LOCATION — NOT INCLUDED IN THIS LOCATION-SCOPED TOTAL.",
      ),
    ).toBeTruthy()
  })

  it('soft-fails the block with a warning while keeping the finalised totals and status', () => {
    renderOk({
      pendingSales: pendingSales({
        available: false,
        error: 'SwiftDOSnet returned 404 Not Found',
        total: 0,
        tableCount: 0,
        excludedTotal: 0,
        excludedTableCount: 0,
        tables: [],
        fetchedAt: null,
        freshness: {
          level: 'SNAPSHOT',
          vendorState: 'disabled',
          checkedAt: null,
          lastSuccessAt: null,
          message: 'TABLETRACKING IS DISABLED — MIRROR ONLY',
        },
      }),
    })
    expect(screen.getByText('PENDING SALES')).toBeTruthy()
    expect(
      screen.getByText('PENDING SALES UNAVAILABLE — SwiftDOSnet returned 404 Not Found'),
    ).toBeTruthy()
    expect(
      screen.getByText('PENDING SALES FRESHNESS — TABLETRACKING IS DISABLED — MIRROR ONLY'),
    ).toBeTruthy()
    expect(screen.getByText('$5000.00')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
  })

  it('shows a clear stale warning when the snapshot may be stale', () => {
    renderOk({
      pendingSales: pendingSales({
        freshness: {
          level: 'STALE',
          vendorState: 'stale',
          checkedAt: '2026-12-15T01:00:00Z',
          lastSuccessAt: '2026-12-15T00:30:00Z',
          message: 'TABLETRACKING IS STALE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT',
        },
      }),
    })
    expect(
      screen.getByText(
        'PENDING SALES MAY BE STALE — TABLETRACKING IS STALE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT',
      ),
    ).toBeTruthy()
  })

  it('renders legacy payloads without pendingSales unchanged', () => {
    renderOk()
    expect(screen.queryByText('PENDING SALES')).toBeNull()
  })

  it('shows combined + per-venue pending blocks in ALL VENUES and excludes shared receivers', () => {
    const base = view({
      venueId: 'v1',
      venueName: 'VENUE ONE',
      fetchedAt: '2026-12-15T01:01:00.000Z',
      rows: [],
      pendingSales: pendingSales({ total: 100, tableCount: 1, excludedTotal: 0, excludedTableCount: 0, tables: [] }),
    })
    const shared = view({
      venueId: 'v2',
      venueName: 'VENUE TWO',
      fetchedAt: '2026-12-15T01:02:00.000Z',
      rows: [],
      pendingSales: pendingSales({ total: 9999, tableCount: 9, tables: [] }),
    })
    const failed = view({
      venueId: 'v3',
      venueName: 'VENUE THREE',
      fetchedAt: '2026-12-15T01:03:00.000Z',
      rows: [],
      pendingSales: pendingSales({
        available: false,
        error: 'TABLE TRACKING UNAVAILABLE',
        total: 0,
        tableCount: 0,
        excludedTotal: 0,
        excludedTableCount: 0,
        tables: [],
        fetchedAt: null,
      }),
    })
    render(
      <SwiftPosSalesWidget
        result={{
          status: 'ALL_VENUES',
          view: {
            generatedAt: '2026-12-15T01:10:00.000Z',
            refreshMinutes: 5,
            appliedLocations: [],
            venues: [
              { state: 'OK', sharedFrom: null, view: base },
              { state: 'OK', sharedFrom: 'VENUE ONE', view: shared },
              { state: 'OK', sharedFrom: null, view: failed },
            ],
            totals: base.totals,
            partial: false,
            complete: true,
            truncated: false,
          },
        }}
        lastUpdatedAt={new Date(2026, 11, 15, 1, 10).getTime()}
      />,
    )

    // Combined block (headline 100, not 100 + 9999 shared receiver), plus each OK venue block.
    expect(screen.getAllByText('PENDING SALES').length).toBe(4)
    expect(screen.queryByText('$10099.00')).toBeNull()
    expect(screen.getAllByText('$100.00').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('$9999.00')).toBeTruthy()
    expect(
      screen.getByText(/PENDING SALES UNAVAILABLE FOR VENUE THREE — TABLE TRACKING UNAVAILABLE/),
    ).toBeTruthy()
  })
})
