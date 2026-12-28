import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LiveStaffWidget } from '@/components/admin/LiveStaffWidget'
import type {
  LiveStaffAllVenuesView,
  LiveStaffCompactView,
  LiveStaffFeedResult,
  LiveStaffView,
} from '@/lib/live-staff'
import { WIDGET_HELP } from '@/lib/widget-help'

function makeView(overrides: Partial<LiveStaffView> = {}): LiveStaffView {
  return {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
    tradingDay: {
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    },
    timezone: 'UTC',
    generatedAt: '2026-12-15T10:00:00.000Z',
    fetchedAt: '2026-12-15T09:55:00.000Z',
    posStatus: 'OK',
    access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
    clockedIn: [],
    roster: [],
    totals: {},
    sales: null,
    ...overrides,
  }
}

const FULL = makeView({
  clockedIn: [
    {
      id: 'c1',
      staffId: 's1',
      name: 'JANE DOE',
      role: 'BARISTA',
      clockInAt: '2026-12-15T08:00:00.000Z',
      clockInLocal: '08:00',
      elapsedHours: 2,
      paidHours: 1.5,
      source: 'HOSPO',
      hourlyRate: 25,
      estimatedCost: 37.5,
      flags: ['OUTSIDE_ROSTER'],
    },
  ],
  roster: [
    {
      id: 'sh1',
      staffId: 's1',
      name: 'JANE DOE',
      role: 'BARISTA',
      startTime: '08:00',
      endTime: '16:00',
      paidHours: 7.5,
      hourlyRate: 25,
      plannedCost: 187.5,
      flags: ['LATE'],
    },
    {
      id: 'sh2',
      staffId: 's2',
      name: 'BOB SMITH',
      role: null,
      startTime: '09:00',
      endTime: '17:00',
      paidHours: 8,
      hourlyRate: 20,
      plannedCost: 160,
      flags: ['NO_SHOW'],
    },
  ],
  totals: {
    rosteredHours: 15.5,
    rosteredCost: 347.5,
    actualHours: 2,
    actualCost: 50,
    varianceHours: -13.5,
    varianceCost: -297.5,
    labourPercent: 20,
  },
  sales: {
    gross: 250,
    net: 217.39,
    receipts: 6,
    attributedGross: 200,
    truncated: true,
    fetchedAt: '2026-12-15T09:55:00.000Z',
    splh: 100,
    rows: [
      {
        clerkId: 'CL1',
        label: 'Jane',
        staffId: 's1',
        staffName: 'JANE DOE',
        gross: 200,
        net: 173.91,
        receipts: 4,
        splh: 100,
      },
    ],
  },
  unlinkedClerks: 2,
})

describe('LiveStaffWidget', () => {
  it('shows PAY HIDDEN on a hidden person\'s rows while totals remain visible (#453)', () => {
    const hiddenView = makeView({
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 1.5,
          source: 'HOSPO',
          payHidden: true,
          flags: [],
        },
      ],
      roster: [
        {
          id: 'sh1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          startTime: '08:00',
          endTime: '16:00',
          paidHours: 7.5,
          payHidden: true,
          flags: [],
        },
      ],
      totals: {
        rosteredHours: 7.5,
        rosteredCost: 187.5,
        actualHours: 1.5,
        actualCost: 37.5,
        varianceHours: -6,
        varianceCost: -150,
      },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view: hiddenView }} />)
    expect(screen.getByText('PAY HIDDEN')).toBeTruthy()
    expect(screen.getByText(/7\.5H · PAY HIDDEN/)).toBeTruthy()
    expect(screen.getByText('$187.50')).toBeTruthy()
    expect(screen.getByText('$37.50')).toBeTruthy()
  })

  it('renders clocked-in rows, roster flags, totals, clerk sales/SPLH and the unlinked shortcut', () => {
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)

    expect(screen.getByText('LIVE STAFF')).toBeTruthy()
    expect(screen.getByText('UPDATED 10:00')).toBeTruthy()
    expect(screen.queryByText('LABOUR % — INCL. UNCONFIRMED')).toBeNull()
    expect(screen.getAllByText('JANE DOE').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(screen.getByText('~$37.50 EST.')).toBeTruthy()
    expect(screen.getByText('OUTSIDE ROSTER')).toBeTruthy()
    expect(screen.getByText('08:00–16:00 · 7.5H · $187.50')).toBeTruthy()
    expect(screen.getByText('LATE')).toBeTruthy()
    expect(screen.getByText('NO SHOW')).toBeTruthy()
    expect(screen.getByText('ROSTERED')).toBeTruthy()
    expect(screen.getByText('LABOUR % — CONFIRMED')).toBeTruthy()
    expect(screen.getByText('20.0%')).toBeTruthy()
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getAllByText('$250.00').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText(/\$200\.00 · SPLH \$100\.00\/H/)).toBeTruthy()
    expect(screen.getAllByText('$100.00/H').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Jane')).toBeTruthy()
    expect(screen.getByText('2 CLERKS NOT LINKED TO STAFF')).toBeTruthy()
    const link = screen.getByRole('link', { name: /SETTINGS → SWIFT POS → STAFF SYNC/ })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
    expect(screen.getByText(/WAGE COSTS ARE ESTIMATES/)).toBeTruthy()
    expect(screen.getByText('POS DATA 09:55')).toBeTruthy()
  })

  it('shows confirmed and predicted labour % side by side when unconfirmed sales are available (#629)', () => {
    const withPending = makeView({
      ...FULL,
      totals: {
        ...FULL.totals,
        labourPercentIncludingUnconfirmed: 16.67,
        unconfirmedSalesGross: 50,
      },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view: withPending }} />)
    expect(screen.getByText('LABOUR % — CONFIRMED')).toBeTruthy()
    expect(screen.getByText('20.0%')).toBeTruthy()
    expect(screen.getByText('LABOUR % — INCL. UNCONFIRMED')).toBeTruthy()
    expect(screen.getByText('16.7%')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'WHAT IS LABOUR % — INCL. UNCONFIRMED?' })
    fireEvent.click(button)
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain(
      WIDGET_HELP['LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED'].body,
    )
  })

  it('shows only confirmed labour % when unconfirmed sales are unavailable/stale (#629)', () => {
    const confirmedOnly = makeView({
      ...FULL,
      totals: {
        rosteredHours: 15.5,
        actualHours: 2,
        actualCost: 50,
        labourPercent: 20,
      },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view: confirmedOnly }} />)
    expect(screen.getByText('LABOUR % — CONFIRMED')).toBeTruthy()
    expect(screen.queryByText('LABOUR % — INCL. UNCONFIRMED')).toBeNull()
    expect(screen.queryByRole('button', { name: /INCL\. UNCONFIRMED/ })).toBeNull()
  })

  it('renders no wage fields or labour % when the server stripped them', () => {
    const stripped = makeView({
      access: { clocks: true, roster: true, wages: false, pos: false, staff: false },
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 1.5,
          source: 'HOSPO',
          flags: [],
        },
      ],
      roster: [
        {
          id: 'sh1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          startTime: '08:00',
          endTime: '16:00',
          paidHours: 7.5,
          flags: [],
        },
      ],
      totals: { rosteredHours: 7.5, actualHours: 2, varianceHours: -5.5 },
    })
    const { container } = render(<LiveStaffWidget result={{ status: 'OK', view: stripped }} />)

    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(screen.getByText('08:00–16:00 · 7.5H')).toBeTruthy()
    expect(screen.queryByText(/EST\./)).toBeNull()
    expect(screen.queryByText(/LABOUR %/)).toBeNull()
    expect(screen.queryByText(/WAGE COSTS/)).toBeNull()
    expect(container.textContent ?? '').not.toContain('$')
  })

  it('renders the trading-day caption and empty states for sessions, roster and linked sales', () => {
    const empty = makeView({
      totals: { rosteredHours: 0, actualHours: 0, varianceHours: 0, labourPercent: null },
      sales: {
        gross: 0,
        net: 0,
        receipts: 0,
        attributedGross: 0,
        truncated: false,
        fetchedAt: null,
        splh: null,
        rows: [],
      },
      unlinkedClerks: 0,
    })
    render(<LiveStaffWidget result={{ status: 'OK', view: empty }} />)

    expect(screen.getByText('TRADING DAY 2026-12-15 · 06:00–06:00')).toBeTruthy()
    expect(screen.getByText("TODAY'S SESSIONS (0)")).toBeTruthy()
    expect(screen.getByText('NO SESSIONS RECORDED TODAY.')).toBeTruthy()
    expect(screen.getByText('NO PUBLISHED SHIFTS TODAY.')).toBeTruthy()
    expect(screen.getByText('NO LINKED CLERK SALES YET.')).toBeTruthy()
    expect(screen.getByText('ALL CLERKS LINKED TO STAFF')).toBeTruthy()
  })

  it('renders active and completed sessions with clock in→out, per-person cost and PAY HIDDEN', () => {
    const view = makeView({
      totals: { actualHours: 9, actualCost: 230, labourPercent: 23 },
      clockedIn: [
        {
          id: 'c-active',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          status: 'ACTIVE',
          elapsedHours: 2,
          paidHours: 1.5,
          source: 'HOSPO',
          hourlyRate: 25,
          estimatedCost: 37.5,
          flags: [],
        },
        {
          id: 'swiftpos:committed:done',
          staffId: 's2',
          name: 'BOB SMITH',
          role: 'FLOOR',
          clockInAt: '2026-12-15T06:00:00.000Z',
          clockInLocal: '06:00',
          status: 'COMPLETED',
          clockOutAt: '2026-12-15T13:00:00.000Z',
          clockOutLocal: '13:00',
          elapsedHours: 7,
          paidHours: 7,
          source: 'SWIFTPOS',
          posSource: 'COMMITTED',
          locationName: 'MAIN BAR',
          hourlyRate: 20,
          estimatedCost: 140,
          flags: [],
        },
        {
          id: 'swiftpos:live:fin',
          staffId: 's3',
          name: 'CAT JONES',
          role: 'FLOOR',
          clockInAt: '2026-12-15T07:00:00.000Z',
          clockInLocal: '07:00',
          status: 'COMPLETED',
          clockOutAt: '2026-12-15T09:00:00.000Z',
          clockOutLocal: '09:00',
          awaitingCommit: true,
          elapsedHours: 2,
          paidHours: 2,
          source: 'SWIFTPOS',
          posSource: 'LIVE',
          payHidden: true,
          flags: [],
        },
      ],
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} />)

    expect(screen.getByText("TODAY'S SESSIONS (3)")).toBeTruthy()
    expect(screen.getAllByText('ACTIVE').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('COMPLETED').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(screen.getByText('FLOOR · MAIN BAR · IN 06:00 → OUT 13:00')).toBeTruthy()
    expect(screen.getByText('~$140.00 EST.')).toBeTruthy()
    expect(screen.getByText('FLOOR · IN 07:00 → OUT 09:00')).toBeTruthy()
    expect(screen.getByText('PAY HIDDEN')).toBeTruthy()
    expect(screen.getByText('AWAITING COMMIT')).toBeTruthy()
    expect(screen.getByText('23.0%')).toBeTruthy()
  })

  it('shows loading, no-access, needs-venue and error states', () => {
    const { rerender } = render(<LiveStaffWidget result={null} />)
    expect(screen.getByText('LOADING')).toBeTruthy()

    rerender(<LiveStaffWidget result={{ status: 'NO_ACCESS' }} />)
    expect(screen.getByText('NO ACCESS TO LIVE STAFF.')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{ status: 'NEEDS_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' }}
      />,
    )
    expect(screen.getByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()

    rerender(<LiveStaffWidget result={{ status: 'ERROR', message: 'COULD NOT REACH THE SERVER' }} />)
    expect(screen.getByText('COULD NOT LOAD LIVE STAFF — COULD NOT REACH THE SERVER')).toBeTruthy()
  })

  it('keeps last good data on a transient error and shows a subtle warning', () => {
    const { rerender } = render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()

    rerender(<LiveStaffWidget result={{ status: 'ERROR', message: 'HTTP 500' }} />)
    expect(screen.getByText('REFRESH FAILED — HTTP 500')).toBeTruthy()
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(screen.getByText('UPDATED 10:00')).toBeTruthy()
  })

  it('renders POS status states without breaking the clock/roster sections', () => {
    const withPos = (posStatus: LiveStaffView['posStatus'], posMessage?: string) =>
      makeView({
        posStatus,
        ...(posMessage ? { posMessage } : {}),
        totals: { actualHours: 1 },
        clockedIn: [
          {
            id: 'c1',
            staffId: 's1',
            name: 'JANE DOE',
            role: null,
            clockInAt: '2026-12-15T09:00:00.000Z',
            clockInLocal: '09:00',
            elapsedHours: 1,
            paidHours: 1,
            source: 'HOSPO',
            flags: [],
          },
        ],
      })

    const { rerender } = render(
      <LiveStaffWidget result={{ status: 'OK', view: withPos('NOT_CONNECTED') }} />,
    )
    expect(screen.getByText(/SWIFT POS NOT CONNECTED/)).toBeTruthy()
    expect(screen.getByText('IN 09:00')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{ status: 'OK', view: withPos('IDENTITY_BLOCKED', 'NOT A SWIFTDOSNET ENDPOINT') }}
      />,
    )
    expect(screen.getByText('SWIFT POS IDENTITY — NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{ status: 'OK', view: withPos('AUTH_FAILED', 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN') }}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{ status: 'OK', view: withPos('UNAVAILABLE', 'COULD NOT REACH SWIFTDOSNET: boom') }}
      />,
    )
    expect(screen.getByText('SWIFT POS UNAVAILABLE — COULD NOT REACH SWIFTDOSNET: boom')).toBeTruthy()
    expect(screen.getByText('IN 09:00')).toBeTruthy()
  })

  it('calls onRefresh from the widget REFRESH button', () => {
    const onRefresh = vi.fn()
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} onRefresh={onRefresh} />)
    fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('renders SwiftPOS clocked-in rows with badge, source chip, break state and location (#419)', () => {
    const view = makeView({
      clockedIn: [
        {
          id: 'swiftpos:live:k1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 2,
          source: 'SWIFTPOS',
          posSource: 'LIVE',
          breakState: 'ON_BREAK',
          breakSinceLocal: '09:30',
          locationName: 'MAIN BAR',
          hourlyRate: 20,
          estimatedCost: 40,
          flags: [],
        },
        {
          id: 'swiftpos:committed:k2',
          staffId: 's2',
          name: 'BOB SMITH',
          role: 'FLOOR',
          clockInAt: '2026-12-15T09:00:00.000Z',
          clockInLocal: '09:00',
          elapsedHours: 1,
          paidHours: 1,
          source: 'SWIFTPOS',
          posSource: 'COMMITTED',
          breakState: 'WORKING',
          locationName: null,
          hourlyRate: 20,
          estimatedCost: 20,
          flags: [],
        },
      ],
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} />)
    expect(screen.getAllByText('SWIFTPOS').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.getByText('COMMITTED')).toBeTruthy()
    expect(screen.getByText('ON BREAK SINCE 09:30')).toBeTruthy()
    expect(screen.getByText('WORKING')).toBeTruthy()
    expect(screen.getByText('BARISTA · MAIN BAR · IN 08:00')).toBeTruthy()
    expect(screen.getByText('FLOOR · IN 09:00')).toBeTruthy()
    expect(screen.getByText('~$40.00 EST.')).toBeTruthy()
  })

  it('renders the SWIFTPOS CLOCKS status block with touch state, counts and unmatched clerks', () => {
    const view = makeView({
      totals: { actualHours: 2 },
      timeClock: {
        status: 'OK',
        touchState: 'snapshot',
        touchNote: 'live unavailable',
        fetchedAt: '2026-12-15T09:59:00.000Z',
        liveCount: 1,
        committedOpenCount: 1,
        matchedCount: 2,
        truncatedLive: true,
        unmatchedClerks: [
          {
            clerk: '55',
            clerkName: 'NEW PERSON',
            sources: ['live'],
            reason: 'UNMATCHED',
            candidateCount: 0,
          },
          {
            clerk: '99',
            clerkName: 'DUP PERSON',
            sources: ['live', 'committed'],
            reason: 'AMBIGUOUS',
            candidateCount: 2,
          },
          {
            clerk: '',
            clerkName: 'MYSTERY PERSON',
            sources: ['live'],
            reason: 'MISSING_CLERK',
            candidateCount: 0,
          },
        ],
      },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} />)
    expect(screen.getByText('SWIFTPOS CLOCKS')).toBeTruthy()
    expect(screen.getByText('SNAPSHOT — NOT LIVE')).toBeTruthy()
    expect(screen.getByText('TRUNCATED')).toBeTruthy()
    expect(screen.getByText(/SOURCE SNAPSHOT — LAST SYNCED COPY, NOT LIVE TOUCH DATA\./)).toBeTruthy()
    expect(screen.getByText(/LIVE UNAVAILABLE/i)).toBeTruthy()
    expect(screen.getByText('MATCHED CLOCKS — 2 · LIVE 1 · OPEN COMMITTED 1')).toBeTruthy()
    expect(screen.getByText('UNMATCHED CLERKS — 3')).toBeTruthy()
    expect(screen.getByText(/CLERK #55 — NEW PERSON · NOT LINKED TO A STAFF MEMBER · LIVE/)).toBeTruthy()
    expect(screen.getByText(/AMBIGUOUS — 2 STAFF MATCH/)).toBeTruthy()
    expect(screen.getByText(/MISSING CLERK NUMBER — MYSTERY PERSON/)).toBeTruthy()
    const staffSyncLink = screen.getByRole('link', { name: /SETTINGS → SWIFT POS → STAFF SYNC/ })
    expect(staffSyncLink.getAttribute('href')).toBe('/admin/settings?tab=swiftpos')
    expect(screen.getByText(/TIME CLOCK DATA 09:59/)).toBeTruthy()
  })

  it('shows closed committed and finished counts in SWIFTPOS CLOCKS additively (#627)', () => {
    const view = makeView({
      totals: { actualHours: 4 },
      timeClock: {
        status: 'OK',
        touchState: 'live',
        liveCount: 0,
        committedOpenCount: 0,
        committedClosedCount: 2,
        finishedCount: 1,
        matchedCount: 3,
      },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} />)
    expect(
      screen.getByText('MATCHED CLOCKS — 3 · LIVE 0 · OPEN COMMITTED 0 · CLOSED COMMITTED 2 · FINISHED 1'),
    ).toBeTruthy()
  })

  it('renders SWIFTPOS CLOCKS failure states with local-unaffected note when local rows exist', () => {
    const withLocal = (timeClock: LiveStaffView['timeClock']) =>
      makeView({
        clockedIn: [
          {
            id: 'c1',
            staffId: 's1',
            name: 'JANE DOE',
            role: null,
            clockInAt: '2026-12-15T09:00:00.000Z',
            clockInLocal: '09:00',
            elapsedHours: 1,
            paidHours: 1,
            source: 'HOSPO',
            flags: [],
          },
        ],
        timeClock,
      })

    const { rerender } = render(
      <LiveStaffWidget result={{ status: 'OK', view: withLocal({ status: 'NOT_CONNECTED' }) }} />,
    )
    expect(screen.getByText(/SWIFT POS NOT CONNECTED — SET THE URL IN SETTINGS → SWIFT POS\./)).toBeTruthy()
    expect(screen.getByText('LOCAL HOSPO CLOCKS ARE UNAFFECTED.')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocal({ status: 'IDENTITY_BLOCKED', message: 'NOT A SWIFTDOSNET ENDPOINT' }),
        }}
      />,
    )
    expect(screen.getByText('SWIFT POS IDENTITY — NOT A SWIFTDOSNET ENDPOINT')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocal({ status: 'AUTH_FAILED', message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN' }),
        }}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocal({
            status: 'NOT_AVAILABLE',
            message: 'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD',
          }),
        }}
      />,
    )
    expect(
      screen.getByText('SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD'),
    ).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocal({ status: 'UNAVAILABLE', message: 'COULD NOT REACH SWIFTDOSNET' }),
        }}
      />,
    )
    expect(
      screen.getByText('SWIFT POS TIME CLOCK UNAVAILABLE — COULD NOT REACH SWIFTDOSNET'),
    ).toBeTruthy()
  })

  it('renders the vendor auth-code scope copy from vendorCode when message is missing (#427)', () => {
    const withLocalClocks = (timeClock: LiveStaffView['timeClock']) =>
      makeView({
        clockedIn: [
          {
            id: 'c1',
            staffId: 's1',
            name: 'JANE DOE',
            role: null,
            clockInAt: '2026-12-15T09:00:00.000Z',
            clockInLocal: '09:00',
            elapsedHours: 1,
            paidHours: 1,
            source: 'HOSPO',
            flags: [],
          },
        ],
        timeClock,
      })

    const { rerender } = render(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocalClocks({ status: 'AUTH_FAILED', vendorCode: 'SCOPE_DENIED' }),
        }}
      />,
    )
    expect(
      screen.getByText('TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)'),
    ).toBeTruthy()
    expect(screen.getByText('LOCAL HOSPO CLOCKS ARE UNAFFECTED.')).toBeTruthy()
    expect(screen.getByRole('link', { name: /SETTINGS → SWIFT POS/ })).toBeTruthy()

    // A server-supplied message still wins over the code-derived copy.
    rerender(
      <LiveStaffWidget
        result={{
          status: 'OK',
          view: withLocalClocks({
            status: 'AUTH_FAILED',
            vendorCode: 'SCOPE_DENIED',
            message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
          }),
        }}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()
    expect(
      screen.queryByText('TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)'),
    ).toBeNull()
  })

  it('does not render the SWIFTPOS CLOCKS block without team.clocks.view', () => {
    const view = makeView({
      access: { clocks: false, roster: true, wages: false, pos: false, staff: false },
      timeClock: { status: 'OK', touchState: 'live', matchedCount: 1 },
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} />)
    expect(screen.queryByText('SWIFTPOS CLOCKS')).toBeNull()
  })
})

describe('LiveStaffWidget location filter caption (#443)', () => {
  it('shows the scoped sales/clocks vs venue-wide local caption and untagged clock note', () => {
    const view = makeView({
      ...FULL,
      appliedLocations: [1],
      untaggedSwiftPosClocks: 2,
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} locationLabel="AKARANA EATERY" />)

    expect(
      screen.getByText(
        /SALES & SWIFTPOS CLOCKS: AKARANA EATERY · LOCAL HOSPO CLOCKS, ROSTER & COST: VENUE-WIDE/,
      ),
    ).toBeTruthy()
    expect(screen.getByText(/SPLH \/ LABOUR % MIX LOCATION SALES WITH VENUE-WIDE LOCAL COST/)).toBeTruthy()
    expect(screen.getByText('2 SWIFTPOS CLOCKS WITHOUT A LOCATION TAG SHOWN.')).toBeTruthy()
    expect(screen.getByText('2 CLERKS NOT LINKED TO STAFF — AKARANA EATERY')).toBeTruthy()
  })

  it('shows a PARTIAL note when one location clerk-sales call failed', () => {
    const view = makeView({
      ...FULL,
      sales: { ...(FULL.sales as NonNullable<LiveStaffView['sales']>), partial: true },
      appliedLocations: [1],
    })
    render(<LiveStaffWidget result={{ status: 'OK', view }} locationLabel="AKARANA EATERY" />)
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText(/ONE LOCATION'S CLERK SALES CALL FAILED/)).toBeTruthy()
  })

  it('keeps today\u2019s rendering without a selection', () => {
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)
    expect(screen.queryByText(/SWIFTPOS CLOCKS:/)).toBeNull()
    expect(screen.queryByText(/SPLH \/ LABOUR % MIX/)).toBeNull()
  })
})

describe('LiveStaffWidget — metric explanations (#497)', () => {
  it('adds a ? button to the labour and sales metrics and opens LABOUR %', () => {
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)

    for (const name of [
      'WHAT IS ROSTERED?',
      'WHAT IS ACTUAL?',
      'WHAT IS VARIANCE?',
      'WHAT IS LABOUR %?',
      'WHAT IS ATTRIBUTED?',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
    expect(screen.getAllByRole('button', { name: 'WHAT IS SALES?' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'WHAT IS SPLH?' })).toHaveLength(2)

    const button = screen.getByRole('button', { name: 'WHAT IS LABOUR %?' })
    fireEvent.click(button)
    const tip = screen.getByRole('tooltip')
    expect(tip.id).toBe(button.getAttribute('aria-controls'))
    expect(tip.textContent).toContain(WIDGET_HELP['LIVE_STAFF.LABOUR_PCT'].body)
    expect(WIDGET_HELP['LIVE_STAFF.ACTUAL'].body).toContain('trading day')
    expect(WIDGET_HELP['LIVE_STAFF.ACTUAL'].body).toContain('completed')
    expect(WIDGET_HELP['LIVE_STAFF.LABOUR_PCT'].body).toContain('trading day')
  })
})

describe('LiveStaffWidget — ALL VENUES (#494)', () => {
  const ALL_ACCESS = { clocks: true, roster: true, wages: true, pos: true, staff: true }

  function compact(overrides: Partial<LiveStaffCompactView> = {}): LiveStaffCompactView {
    return {
      venueId: 'v1',
      venueName: 'VENUE ONE',
      sharedFrom: null,
      date: '2026-12-15',
      timezone: 'UTC',
      fetchedAt: '2026-12-15T09:55:00.000Z',
      posStatus: 'OK',
      access: { ...ALL_ACCESS },
      clockedInCount: 2,
      rosterCount: 3,
      totals: {
        rosteredHours: 15.5,
        rosteredCost: 347.5,
        actualHours: 4,
        actualCost: 100,
        varianceHours: -11.5,
        varianceCost: -247.5,
        labourPercent: 20,
      },
      salesGross: 500,
      unlinkedClerks: 1,
      complete: true,
      partial: false,
      truncated: false,
      ...overrides,
    }
  }

  function allVenuesView(overrides: Partial<LiveStaffAllVenuesView> = {}): LiveStaffAllVenuesView {
    return {
      generatedAt: '2026-12-15T10:00:00.000Z',
      refreshMinutes: 5,
      appliedLocations: [],
      venues: [
        { state: 'OK', sharedFrom: null, view: compact() },
        {
          state: 'OK',
          sharedFrom: 'SOURCE VENUE',
          view: compact({
            venueId: 'v2',
            venueName: 'VENUE TWO',
            fetchedAt: '2026-12-15T09:57:00.000Z',
            clockedInCount: 1,
            rosterCount: 2,
            totals: {
              rosteredHours: 8,
              rosteredCost: 180,
              actualHours: 2,
              actualCost: 50,
              varianceHours: -6,
              varianceCost: -130,
              labourPercent: 10,
            },
            salesGross: 250,
            unlinkedClerks: 2,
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
        clockedInCount: 2,
        rosteredHours: 15.5,
        rosteredCost: 347.5,
        actualHours: 4,
        actualCost: 100,
        varianceHours: -11.5,
        varianceCost: -247.5,
        labourPercent: 20,
        salesGross: 500,
      },
      partial: true,
      complete: false,
      truncated: false,
      ...overrides,
    }
  }

  it('renders an overall totals strip and compact per-venue cards', () => {
    render(
      <LiveStaffWidget
        result={{ status: 'ALL_VENUES', view: allVenuesView() }}
        locationLabel="MAIN BAR"
      />,
    )

    expect(screen.getByText('LIVE STAFF')).toBeTruthy()
    expect(screen.getByText('UPDATED 09:55')).toBeTruthy()
    expect(screen.getByText('PARTIAL')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')).toBeTruthy()
    expect(screen.getByText('CLOCKED IN')).toBeTruthy()
    expect(screen.getAllByText('ROSTERED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ACTUAL').length).toBeGreaterThan(0)
    expect(screen.getAllByText('VARIANCE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('LABOUR % — CONFIRMED').length).toBeGreaterThan(0)
    expect(screen.queryByText('LABOUR % — INCL. UNCONFIRMED')).toBeNull()
    expect(screen.getAllByText('20.0%').length).toBeGreaterThan(0)
    expect(screen.getByText('15.5H')).toBeTruthy()
    expect(screen.getByText('$347.50')).toBeTruthy()
    expect(screen.getByText('4H')).toBeTruthy()
    expect(screen.getByText('$100.00')).toBeTruthy()
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0)
    expect(screen.getByText(/SALES & SWIFTPOS CLOCKS: MAIN BAR/)).toBeTruthy()
    expect(screen.getAllByText(/VENUE ONE/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/VENUE TWO/).length).toBeGreaterThan(0)
    expect(screen.getByText('SHARED FROM SOURCE VENUE')).toBeTruthy()
    expect(screen.getByText(/CLOCKED IN 2 · ROSTER 3/)).toBeTruthy()
    expect(screen.getAllByText('POS: OK').length).toBe(2)
    expect(screen.getByText('1 CLERK NOT LINKED TO STAFF')).toBeTruthy()
    expect(screen.getByText('2 CLERKS NOT LINKED TO STAFF')).toBeTruthy()
    expect(screen.getByText(/WAGE COSTS ARE ESTIMATES/)).toBeTruthy()
    expect(screen.getByText('NO ACCESS — VENUE FOUR')).toBeTruthy()
    expect(screen.getByText('VENUE THREE')).toBeTruthy()
    expect(screen.getByText('UNAVAILABLE — COULD NOT REACH SWIFTDOSNET')).toBeTruthy()
  })

  it('omits wage fields and the wage note when stripped', () => {
    const stripped = allVenuesView({
      venues: [
        {
          state: 'OK',
          sharedFrom: null,
          view: compact({
            access: { clocks: true, roster: false, wages: false, pos: false, staff: false },
            posStatus: 'NO_ACCESS',
            totals: { actualHours: 2 },
            salesGross: undefined,
            unlinkedClerks: undefined,
          }),
        },
      ],
      totals: { clockedInCount: 2, actualHours: 4 },
      partial: false,
      complete: true,
    })
    render(<LiveStaffWidget result={{ status: 'ALL_VENUES', view: stripped }} />)

    expect(screen.getByText('COMPLETE')).toBeTruthy()
    expect(screen.getByText('COMBINED TOTAL — ALL VENUES')).toBeTruthy()
    expect(screen.getByText('CLOCKED IN')).toBeTruthy()
    expect(screen.getAllByText('ACTUAL').length).toBeGreaterThan(0)
    expect(screen.queryByText('ROSTERED')).toBeNull()
    expect(screen.queryByText('VARIANCE')).toBeNull()
    expect(screen.queryByText(/LABOUR %/)).toBeNull()
    expect(screen.queryByText('SALES')).toBeNull()
    expect(screen.queryByText(/WAGE COSTS/)).toBeNull()
    expect(screen.getByText('POS: NO ACCESS')).toBeTruthy()
  })

  it('renders error rows and empty breakdowns safely', () => {
    const { rerender } = render(
      <LiveStaffWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({ venues: [], totals: { clockedInCount: 0 }, partial: false, complete: true }),
        }}
      />,
    )
    expect(screen.getByText('NO VENUES AVAILABLE.')).toBeTruthy()
    expect(screen.getByText('COMBINED TOTAL — ALL VENUES')).toBeTruthy()

    rerender(
      <LiveStaffWidget
        result={{
          status: 'ALL_VENUES',
          view: allVenuesView({
            venues: [
              {
                state: 'OK',
                sharedFrom: null,
                view: compact({
                  venueId: 'v2',
                  venueName: 'VENUE TWO',
                  posStatus: 'AUTH_FAILED',
                  posMessage: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
                  partial: true,
                  complete: false,
                }),
              },
            ],
            partial: true,
            complete: false,
          }),
        }}
      />,
    )
    expect(screen.getByText('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')).toBeTruthy()
    expect(screen.getByText('PARTIAL TOTAL — 1 VENUE UNAVAILABLE')).toBeTruthy()
  })

  it('shows both labour % figures on the combined strip and per-venue cards when pending is usable (#629)', () => {
    const view = allVenuesView({
      venues: [
        {
          state: 'OK',
          sharedFrom: null,
          view: compact({
            totals: {
              rosteredHours: 15.5,
              rosteredCost: 347.5,
              actualHours: 4,
              actualCost: 100,
              varianceHours: -11.5,
              varianceCost: -247.5,
              labourPercent: 20,
              labourPercentIncludingUnconfirmed: 13.33,
              unconfirmedSalesGross: 250,
            },
          }),
        },
      ],
      totals: {
        clockedInCount: 2,
        rosteredHours: 15.5,
        rosteredCost: 347.5,
        actualHours: 4,
        actualCost: 100,
        varianceHours: -11.5,
        varianceCost: -247.5,
        labourPercent: 20,
        labourPercentIncludingUnconfirmed: 13.33,
        unconfirmedSalesGross: 250,
        salesGross: 500,
      },
    })
    render(<LiveStaffWidget result={{ status: 'ALL_VENUES', view }} />)
    expect(screen.getAllByText('LABOUR % — CONFIRMED').length).toBe(2)
    expect(screen.getAllByText('LABOUR % — INCL. UNCONFIRMED').length).toBe(2)
    expect(screen.getAllByText('20.0%').length).toBe(2)
    expect(screen.getAllByText('13.3%').length).toBe(2)
    expect(
      screen.getByRole('button', { name: 'WHAT IS LABOUR % — INCL. UNCONFIRMED?' }),
    ).toBeTruthy()
  })

  it('keeps the single-venue rendering unchanged', () => {
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)
    expect(screen.getByText('LIVE STAFF')).toBeTruthy()
    expect(screen.queryByText(/COMBINED TOTAL/)).toBeNull()
    expect(screen.getByText('UPDATED 10:00')).toBeTruthy()
  })
})
