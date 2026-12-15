import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LiveStaffWidget } from '@/components/admin/LiveStaffWidget'
import type { LiveStaffFeedResult, LiveStaffView } from '@/lib/live-staff'

function makeView(overrides: Partial<LiveStaffView> = {}): LiveStaffView {
  return {
    venueId: 'v1',
    venueName: 'TEST VENUE',
    date: '2026-12-15',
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
  it('renders clocked-in rows, roster flags, totals, clerk sales/SPLH and the unlinked shortcut', () => {
    render(<LiveStaffWidget result={{ status: 'OK', view: FULL }} />)

    expect(screen.getByText('LIVE STAFF')).toBeTruthy()
    expect(screen.getByText('UPDATED 10:00')).toBeTruthy()
    expect(screen.getAllByText('JANE DOE').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('BARISTA · IN 08:00')).toBeTruthy()
    expect(screen.getByText('~$37.50 EST.')).toBeTruthy()
    expect(screen.getByText('OUTSIDE ROSTER')).toBeTruthy()
    expect(screen.getByText('08:00–16:00 · 7.5H · $187.50')).toBeTruthy()
    expect(screen.getByText('LATE')).toBeTruthy()
    expect(screen.getByText('NO SHOW')).toBeTruthy()
    expect(screen.getByText('ROSTERED')).toBeTruthy()
    expect(screen.getByText('LABOUR %')).toBeTruthy()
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
    expect(screen.queryByText('LABOUR %')).toBeNull()
    expect(screen.queryByText(/WAGE COSTS/)).toBeNull()
    expect(container.textContent ?? '').not.toContain('$')
  })

  it('renders empty states for clocks, roster and linked sales', () => {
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

    expect(screen.getByText('NOBODY CLOCKED IN RIGHT NOW.')).toBeTruthy()
    expect(screen.getByText('NO PUBLISHED SHIFTS TODAY.')).toBeTruthy()
    expect(screen.getByText('NO LINKED CLERK SALES YET.')).toBeTruthy()
    expect(screen.getByText('ALL CLERKS LINKED TO STAFF')).toBeTruthy()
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
})
