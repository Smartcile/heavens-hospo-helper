import type { ComponentProps } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { CoversWidget } from '@/components/admin/CoversWidget'
import type { CoversAllVenuesView, CoversVsBookingsView } from '@/lib/covers-vs-bookings'
import { WIDGET_HELP } from '@/lib/widget-help'

const NOW = new Date('2026-12-15T01:06:00.000Z')

function view(overrides: Partial<CoversVsBookingsView> = {}): CoversVsBookingsView {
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
    refreshMinutes: 5,
    fetchedAt: '2026-12-15T01:05:00.000Z',
    cached: false,
    bookedPax: 30,
    posCovers: 42,
    adultCovers: 40,
    childCovers: 2,
    receipts: 18,
    gross: 510.5,
    coversPerReceipt: 2.33,
    spendPerCover: 12.15,
    walkIns: 12,
    counterOnly: false,
    partial: false,
    truncated: false,
    complete: true,
    ...overrides,
  }
}

function renderOk(
  overrides: Partial<CoversVsBookingsView> = {},
  props: Partial<ComponentProps<typeof CoversWidget>> = {},
) {
  return render(
    <CoversWidget
      result={{ status: 'OK', view: view(overrides) }}
      lastUpdatedAt={NOW.getTime()}
      now={NOW}
      {...props}
    />,
  )
}

describe('CoversWidget — OK state', () => {
  it('renders booked pax, POS covers, walk-ins, receipts, spend per cover, freshness and notes', () => {
    renderOk()

    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getByText('TRADING DAY 2026-12-15 · 06:00–06:00')).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 01:05')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('BOOKED PAX')).toBeTruthy()
    expect(screen.getByText('30')).toBeTruthy()
    expect(screen.getByText('POS COVERS')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
    expect(screen.getByText('WALK-INS')).toBeTruthy()
    expect(screen.getByText('+12')).toBeTruthy()
    expect(screen.getByText('RECEIPTS')).toBeTruthy()
    expect(screen.getByText('18')).toBeTruthy()
    expect(screen.getByText('SPEND / COVER')).toBeTruthy()
    expect(screen.getByText('$12.15')).toBeTruthy()
    expect(screen.getByText('ADULT 40 · CHILD 2')).toBeTruthy()
    expect(screen.getByText(/COUNTER AND TAKEAWAY RECEIPTS CARRY NONE/)).toBeTruthy()
    expect(screen.getByText(/EVENT-PUSHED\s+BOOKINGS NOT DOUBLE-COUNTED/)).toBeTruthy()
    const link = screen.getByRole('link', { name: /SETTINGS → SWIFT POS/ })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
  })

  it('shows a signed negative walk-in difference and flags it rather than clamping', () => {
    renderOk({ bookedPax: 50, posCovers: 42, walkIns: -8 })

    expect(screen.getByText('-8')).toBeTruthy()
    expect(screen.getByText(/NEGATIVE WALK-INS/)).toBeTruthy()
  })

  it('renders counter/takeaway-only receipts with — spend per cover and no invented heads', () => {
    renderOk({
      posCovers: 0,
      adultCovers: 0,
      childCovers: 0,
      receipts: 12,
      gross: 180,
      spendPerCover: null,
      walkIns: -30,
      counterOnly: true,
    })

    // POS COVERS is 0 and SPEND / COVER renders an em dash.
    expect(screen.getByText('POS COVERS').nextElementSibling?.textContent).toBe('0')
    expect(screen.getByText('SPEND / COVER').nextElementSibling?.textContent).toBe('—')
    expect(screen.getByText(/COUNTER\/TAKEAWAY ONLY/)).toBeTruthy()
    expect(screen.getByText(/WITH ZERO COVERS/)).toBeTruthy()
  })

  it('renders an empty-day message when there are no covers, receipts or bookings', () => {
    renderOk({
      bookedPax: 0,
      posCovers: 0,
      adultCovers: 0,
      childCovers: 0,
      receipts: 0,
      gross: 0,
      spendPerCover: null,
      walkIns: 0,
    })
    expect(screen.getByText('NO COVERS OR BOOKINGS RECORDED FOR THIS TRADING DAY.')).toBeTruthy()
  })

  it('renders PARTIAL with unknown booked pax', () => {
    renderOk({
      bookedPax: null,
      walkIns: null,
      partial: true,
      complete: false,
      spendPerCover: 20.02,
      posCovers: 23,
      adultCovers: 20,
      childCovers: 3,
      receipts: 10,
    })

    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.queryByText('COMPLETE')).toBeNull()
    expect(screen.getByText('BOOKED PAX').nextElementSibling?.textContent).toBe('—')
    expect(screen.getByText('WALK-INS').nextElementSibling?.textContent).toBe('—')
    expect(screen.getByText(/PARTIAL — ONE SIDE OF THE COMPARISON IS UNAVAILABLE/)).toBeTruthy()
    expect(screen.getByText(/\$20\.02/)).toBeTruthy()
  })

  it('renders TRUNCATED', () => {
    renderOk({ truncated: true, complete: false })
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.queryByText('COMPLETE')).toBeNull()
    expect(screen.getByText(/TRUNCATED — THE POS RETURNED ITS ROW LIMIT/)).toBeTruthy()
  })

  it('does not show the empty-day message while PARTIAL with unknown booked pax and zero POS', () => {
    renderOk({
      bookedPax: null,
      posCovers: 0,
      adultCovers: 0,
      childCovers: 0,
      receipts: 0,
      gross: 0,
      spendPerCover: null,
      walkIns: null,
      partial: true,
      complete: false,
    })

    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.queryByText('NO COVERS OR BOOKINGS RECORDED FOR THIS TRADING DAY.')).toBeNull()
  })

  it('keeps the last good view and shows a refresh warning on a failed refresh', () => {
    renderOk({}, {
      error: 'COULD NOT REACH THE SERVER',
      lastUpdatedAt: new Date(2026, 11, 15, 1, 5).getTime(),
    })
    expect(screen.getByText('BOOKED PAX')).toBeTruthy()
    expect(screen.getByText('REFRESH FAILED — SHOWING 01:05 DATA')).toBeTruthy()
  })

  it('opens the plain-English explanations for the covers metrics (#497)', () => {
    renderOk()

    for (const name of [
      'WHAT IS BOOKED PAX?',
      'WHAT IS POS COVERS?',
      'WHAT IS WALK-INS?',
      'WHAT IS RECEIPTS?',
      'WHAT IS SPEND / COVER?',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }

    const button = screen.getByRole('button', { name: 'WHAT IS WALK-INS?' })
    fireEvent.click(button)
    const tip = screen.getByRole('tooltip')
    expect(tip.id).toBe(button.getAttribute('aria-controls'))
    expect(tip.textContent).toContain(WIDGET_HELP['COVERS.WALK_INS'].body)
  })
})

describe('CoversWidget — non-OK states', () => {
  it('shows LOADING with no result and no error', () => {
    render(<CoversWidget result={null} />)
    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getByText('LOADING')).toBeTruthy()
  })

  it('shows a danger panel when the first load failed', () => {
    render(<CoversWidget result={null} error="COULD NOT REACH THE SERVER" />)
    expect(
      screen.getByText('COULD NOT LOAD COVERS VS BOOKINGS — COULD NOT REACH THE SERVER'),
    ).toBeTruthy()
  })

  it('renders SELECT_VENUE under ALL VENUES', () => {
    render(
      <CoversWidget
        result={{ status: 'SELECT_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' }}
      />,
    )
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()
  })

  it('renders NOT_CONFIGURED, AUTH_FAILED, ERROR and NO_ACCESS', () => {
    const { rerender } = render(<CoversWidget result={{ status: 'NOT_CONFIGURED', message: '' }} />)
    expect(
      screen.getByText(/SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS/)
    ).toBeTruthy()

    rerender(
      <CoversWidget
        result={{ status: 'AUTH_FAILED', message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN', authFailed: true }}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()

    rerender(<CoversWidget result={{ status: 'ERROR', message: 'SWIFT DOSNET UNAVAILABLE' }} />)
    expect(screen.getByText('COULD NOT LOAD COVERS VS BOOKINGS — SWIFT DOSNET UNAVAILABLE')).toBeTruthy()

    rerender(<CoversWidget result={{ status: 'NO_ACCESS' }} />)
    expect(screen.getByText('NO ACCESS TO SWIFT POS COVERS.')).toBeTruthy()
  })
})

describe('CoversWidget location filter caption (#443)', () => {
  it('shows POS covers scoped to the selection while booked pax stays venue-wide', () => {
    renderOk({}, { locationLabel: 'AKARANA EATERY' })
    expect(
      screen.getByText('POS COVERS: AKARANA EATERY · BOOKED PAX: VENUE-WIDE'),
    ).toBeTruthy()
  })

  it('omits the caption when no location filter is selected', () => {
    renderOk()
    expect(screen.queryByText(/BOOKED PAX: VENUE-WIDE/)).toBeNull()
  })
})

describe('CoversWidget — ALL VENUES (#494)', () => {
  function venueView(venueId: string, venueName: string, overrides: Partial<CoversVsBookingsView> = {}) {
    return view({
      venueId,
      venueName,
      fetchedAt: '2026-12-15T01:01:00.000Z',
      ...overrides,
    })
  }

  function allVenuesView(overrides: Partial<CoversAllVenuesView> = {}): CoversAllVenuesView {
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
            bookedPax: 30,
            posCovers: 42,
            walkIns: 12,
            receipts: 18,
            gross: 510.5,
            spendPerCover: 12.15,
          }),
        },
        {
          state: 'OK',
          sharedFrom: 'SOURCE VENUE',
          view: venueView('v2', 'VENUE TWO', {
            date: '2026-12-16',
            fetchedAt: '2026-12-15T01:02:00.000Z',
            bookedPax: 20,
            posCovers: 18,
            walkIns: -2,
            receipts: 8,
            gross: 260.5,
            spendPerCover: 14.47,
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
      totals: {
        bookedPax: 50,
        posCovers: 60,
        adultCovers: 56,
        childCovers: 4,
        receipts: 26,
        gross: 771,
        coversPerReceipt: 2.31,
        spendPerCover: 12.85,
        walkIns: 10,
        counterOnly: false,
      },
      partial: true,
      complete: false,
      truncated: false,
      ...overrides,
    }
  }

  it('renders per-venue rows, combined total strip, shared badge and failed/denied rows', () => {
    render(
      <CoversWidget
        result={{ status: 'ALL_VENUES', view: allVenuesView() }}
        lastUpdatedAt={NOW.getTime()}
        now={NOW}
        locationLabel="MAIN BAR"
      />,
    )

    expect(screen.getByText('COVERS VS BOOKINGS')).toBeTruthy()
    expect(screen.getByText('LAST UPDATED 01:01')).toBeTruthy()
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText('POS COVERS: MAIN BAR · BOOKED PAX: VENUE-WIDE')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')).toBeTruthy()
    expect(screen.queryByText('COMBINED TOTAL — ALL VENUES')).toBeNull()
    expect(screen.getByText('VENUE')).toBeTruthy()
    expect(screen.getAllByText('BOOKED PAX').length).toBeGreaterThan(0)
    expect(screen.getAllByText('POS COVERS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('WALK-INS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('RECEIPTS').length).toBeGreaterThan(0)
    expect(screen.getAllByText('SPEND / COVER').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/VENUE ONE/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/VENUE TWO/).length).toBeGreaterThan(0)
    expect(screen.getByText('SHARED FROM SOURCE VENUE')).toBeTruthy()
    expect(screen.getByText(/2026-12-16/)).toBeTruthy()
    // Combined totals recomputed from the two non-shared venues.
    expect(screen.getByText('$12.85')).toBeTruthy()
    expect(screen.getByText('+10')).toBeTruthy()
    // Venue TWO has negative walk-ins (−2), rendered signed and warned.
    expect(screen.getByText('-2')).toBeTruthy()
    expect(screen.getByText('NO ACCESS — VENUE FOUR')).toBeTruthy()
    expect(screen.getByText('VENUE THREE')).toBeTruthy()
    expect(screen.getByText('UNAVAILABLE — COULD NOT REACH SWIFTDOSNET')).toBeTruthy()
  })

  it('shows COMPLETE and a combined total when every venue is OK', () => {
    const base = allVenuesView()
    render(
      <CoversWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({
            venues: base.venues.slice(0, 2),
            partial: false,
            complete: true,
          }),
        }}
        lastUpdatedAt={NOW.getTime()}
        now={NOW}
      />,
    )
    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('COMBINED TOTAL — ALL VENUES')).toBeTruthy()
    expect(screen.queryByText(/PARTIAL TOTAL/)).toBeNull()
    expect(screen.getByText('SHARED FROM SOURCE VENUE')).toBeTruthy()
  })

  it('renders empty and all-denied breakdowns safely', () => {
    const emptyTotals = {
      bookedPax: null,
      posCovers: null,
      adultCovers: null,
      childCovers: null,
      receipts: null,
      gross: null,
      coversPerReceipt: null,
      spendPerCover: null,
      walkIns: null,
      counterOnly: false,
    }
    const { rerender } = render(
      <CoversWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({ venues: [], totals: emptyTotals, partial: false, complete: true }),
        }}
        lastUpdatedAt={NOW.getTime()}
        now={NOW}
      />,
    )
    expect(screen.getByText('NO VENUES AVAILABLE.')).toBeTruthy()
    expect(screen.getByText('COMPLETE')).toBeTruthy()

    rerender(
      <CoversWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({
            venues: [
              { state: 'NO_ACCESS', venueId: 'v1', venueName: 'VENUE ONE', sharedFrom: null, error: 'NO ACCESS' },
            ],
            totals: emptyTotals,
            partial: true,
            complete: false,
          }),
        }}
        lastUpdatedAt={NOW.getTime()}
        now={NOW}
      />,
    )
    expect(screen.getByText('NO ACCESS — VENUE ONE')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 1 VENUE UNAVAILABLE')).toBeTruthy()
  })
})
