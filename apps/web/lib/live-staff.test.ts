import { describe, it, expect } from 'vitest'
import {
  LIVE_STAFF_LATE_GRACE_MINUTES,
  buildLiveStaffView,
  compactLiveStaffView,
  liveStaffAllVenuesMetrics,
  parseLiveStaffResponse,
  stripLiveStaffView,
  summariseLiveStaffCompactTotals,
  type LiveStaffAccess,
  type LiveStaffCompactView,
  type LiveStaffPerson,
  type LiveStaffTimeClockState,
  type LiveStaffView,
} from './live-staff'
import { aggregateStatus, allVenuesTotalNote } from './dashboard-all-venues'

const NOW = new Date('2026-12-15T10:00:00.000Z')

const JANE: LiveStaffPerson = {
  id: 's1',
  firstName: 'JANE',
  lastName: 'DOE',
  hourlyRate: 20,
  swiftPosId: 'CL1',
  positions: [
    { positionId: 'p1', hourlyRate: 25, positionRate: 30, positionName: 'BARISTA' },
    { positionId: 'p2', positionRate: 28, positionName: 'DUTY MANAGER' },
  ],
}

const BOB: LiveStaffPerson = {
  id: 's2',
  firstName: 'BOB',
  lastName: 'SMITH',
  hourlyRate: 20,
  swiftPosId: 'cl2',
  positions: [{ positionId: 'p2', positionRate: 28, positionName: 'DUTY MANAGER' }],
}

function base(overrides: Record<string, unknown> = {}) {
  return buildLiveStaffView({
    venueId: 'v1',
    venueName: 'TEST VENUE',
    now: NOW,
    timezone: 'UTC',
    staff: [JANE, BOB],
    clocks: [],
    shifts: [],
    ...overrides,
  })
}

describe('buildLiveStaffView — clocked-in rows and rates', () => {
  it('computes elapsed/paid hours, venue-local clock-in and estimated cost via rate precedence', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 30,
          position: { name: 'BARISTA' },
        },
        {
          id: 'c2',
          staffId: 's2',
          positionId: 'p2',
          clockIn: '2026-12-15T09:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
          position: { name: 'DUTY MANAGER', hourlyRate: 18 },
        },
      ],
      shifts: [{ id: 'sh1', staffId: 's1', positionId: 'p1', startTime: '08:00', endTime: '16:00' }],
    })

    expect(view.clockedIn).toHaveLength(2)
    const jane = view.clockedIn.find((r) => r.staffId === 's1')!
    // StaffPosition override 25 wins over Position 30 / Staff 20.
    expect(jane).toMatchObject({
      name: 'JANE DOE',
      role: 'BARISTA',
      clockInLocal: '08:00',
      elapsedHours: 2,
      paidHours: 1.5,
      hourlyRate: 25,
      estimatedCost: 37.5,
      flags: [],
    })
    const bob = view.clockedIn.find((r) => r.staffId === 's2')!
    // No StaffPosition override → Position rate 28 wins over Staff 20 (inline
    // relation rate 18 is not used because the staff role has the Position row).
    expect(bob).toMatchObject({ elapsedHours: 1, paidHours: 1, hourlyRate: 28, estimatedCost: 28 })
    // Outside roster: Bob has no publication shift today.
    expect(bob.flags).toEqual(['OUTSIDE_ROSTER'])
  })

  it('clamps paid hours at 0 when breaks exceed elapsed and future clock-ins at 0', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T09:45:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 60,
        },
        {
          id: 'c2',
          staffId: 's2',
          clockIn: '2026-12-15T11:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
    })
    const first = view.clockedIn.find((r) => r.staffId === 's1')!
    expect(first.elapsedHours).toBe(0.25)
    expect(first.paidHours).toBe(0)
    expect(first.estimatedCost).toBe(0)
    const second = view.clockedIn.find((r) => r.staffId === 's2')!
    expect(second.elapsedHours).toBe(0)
    expect(second.paidHours).toBe(0)
  })

  it('includes completed clocks in the session list with clock-out and cost, and uses fallback rate layers', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p3',
          clockIn: '2026-12-15T09:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
          position: { name: 'FLOOR', hourlyRate: 22 },
        },
        {
          id: 'c2',
          staffId: 's2',
          clockIn: '2026-12-15T07:00:00.000Z',
          clockOut: '2026-12-15T08:00:00.000Z',
          isActive: false,
          breaksMinutes: 0,
        },
      ],
    })
    expect(view.clockedIn.map((r) => r.id)).toEqual(['c2', 'c1'])
    const completed = view.clockedIn.find((r) => r.id === 'c2')!
    expect(completed).toMatchObject({
      status: 'COMPLETED',
      clockInLocal: '07:00',
      clockOutAt: '2026-12-15T08:00:00.000Z',
      clockOutLocal: '08:00',
      elapsedHours: 1,
      paidHours: 1,
      hourlyRate: 20,
      estimatedCost: 20,
      flags: ['OUTSIDE_ROSTER'],
    })
    const active = view.clockedIn.find((r) => r.id === 'c1')!
    // No StaffPosition/Position row for p3 → inline Position rate 22 over Staff 20.
    expect(active).toMatchObject({
      status: 'ACTIVE',
      hourlyRate: 22,
      role: 'FLOOR',
    })
    expect('clockOutAt' in active).toBe(false)
    expect(view.totals.actualHours).toBe(2)
    expect(view.totals.actualCost).toBe(42)
  })

  it('formats clock-in in the venue timezone', () => {
    const view = base({
      timezone: 'Pacific/Auckland',
      now: new Date('2026-12-15T00:30:00.000Z'),
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T00:00:00.000Z',
          clockOut: null,
          isActive: true,
        },
      ],
      shifts: [{ id: 'sh1', staffId: 's1', startTime: '12:00', endTime: '20:00' }],
    })
    expect(view.date).toBe('2026-12-15')
    expect(view.clockedIn[0].clockInLocal).toBe('13:00')
  })
})

describe('buildLiveStaffView — trading day window and totals', () => {
  it('uses the venue trading day (default 06:00) and clips a session crossing the boundary with prorated breaks', () => {
    const view = base({
      now: new Date('2026-12-15T10:00:00.000Z'),
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T05:00:00.000Z',
          clockOut: '2026-12-15T09:00:00.000Z',
          isActive: false,
          breaksMinutes: 60,
        },
      ],
    })
    // 4h session crosses 06:00 with a 60m break → clipped 3h carries 45m of
    // break → 2.25h actual at the $20 base rate.
    expect(view.date).toBe('2026-12-15')
    expect(view.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
    expect(view.totals.actualHours).toBe(2.25)
    expect(view.totals.actualCost).toBe(45)
    // The completed row itself shows its full 4h span and cost, not the clip.
    expect(view.clockedIn[0]).toMatchObject({
      status: 'COMPLETED',
      elapsedHours: 4,
      paidHours: 3,
      estimatedCost: 60,
    })
  })

  it('resolves the previous trading day before the start boundary and honours a custom tradingDayStart', () => {
    const beforeDefaultStart = base({
      now: new Date('2026-12-15T05:59:00.000Z'),
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T03:00:00.000Z',
          clockOut: '2026-12-15T05:00:00.000Z',
          isActive: false,
          breaksMinutes: 0,
        },
      ],
    })
    expect(beforeDefaultStart.date).toBe('2026-12-14')
    expect(beforeDefaultStart.tradingDay).toEqual({
      date: '2026-12-14',
      start: '06:00',
      label: 'TRADING DAY 2026-12-14 · 06:00–06:00',
    })
    // 03:00–05:00 UTC on the 15th is still the 14th trading day and counts.
    expect(beforeDefaultStart.totals.actualHours).toBe(2)
    expect(beforeDefaultStart.totals.actualCost).toBe(40)

    const customStart = base({
      now: new Date('2026-12-15T05:59:00.000Z'),
      tradingDayStart: '05:00',
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T05:30:00.000Z',
          clockOut: '2026-12-15T06:30:00.000Z',
          isActive: false,
          breaksMinutes: 0,
        },
      ],
    })
    expect(customStart.date).toBe('2026-12-15')
    expect(customStart.tradingDay).toEqual({
      date: '2026-12-15',
      start: '05:00',
      label: 'TRADING DAY 2026-12-15 · 05:00–05:00',
    })
    expect(customStart.totals.actualHours).toBe(1)
  })

  it('keeps end-of-day actual hours, cost and labour % after everyone has clocked out', () => {
    const view = base({
      now: new Date('2026-12-15T17:00:00.000Z'),
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: '2026-12-15T16:00:00.000Z',
          isActive: false,
          breaksMinutes: 30,
        },
      ],
      shifts: [
        {
          id: 'sh1',
          staffId: 's1',
          positionId: 'p1',
          startTime: '08:00',
          endTime: '16:00',
          breakMinutes: 30,
        },
      ],
      sales: {
        rows: [],
        totals: { gross: 1000, net: 869.57, receipts: 20 },
      },
    })
    expect(view.clockedIn).toHaveLength(1)
    expect(view.clockedIn[0]).toMatchObject({
      status: 'COMPLETED',
      clockInLocal: '08:00',
      clockOutLocal: '16:00',
      paidHours: 7.5,
      hourlyRate: 25,
      estimatedCost: 187.5,
      flags: [],
    })
    expect(view.totals).toMatchObject({
      actualHours: 7.5,
      actualCost: 187.5,
      labourPercent: 18.75,
    })
    expect(view.roster[0].flags).toEqual([])
  })

  it('computes rostered vs actual totals, variance and labour % of total sales', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
      shifts: [
        {
          id: 'sh1',
          staffId: 's1',
          positionId: 'p1',
          startTime: '08:00',
          endTime: '16:00',
          breakMinutes: 30,
        },
      ],
      sales: {
        rows: [{ clerkId: 'CL1', label: 'Jane', gross: 200, net: 173.91, receipts: 4 }],
        totals: { gross: 250, net: 217.39, receipts: 5 },
      },
    })
    expect(view.roster[0]).toMatchObject({
      paidHours: 7.5,
      hourlyRate: 25,
      plannedCost: 187.5,
      flags: [],
    })
    expect(view.totals).toEqual({
      rosteredHours: 7.5,
      rosteredCost: 187.5,
      actualHours: 2,
      actualCost: 50,
      varianceHours: -5.5,
      varianceCost: -137.5,
      // 50 / 250 total sales × 100
      labourPercent: 20,
    })
  })

  it('handles no roster and no sales without fabricating flags or percentages', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
    })
    expect(view.roster).toEqual([])
    expect(view.sales).toBeNull()
    expect(view.totals.rosteredHours).toBe(0)
    expect(view.totals.labourPercent).toBeNull()
    expect(view.clockedIn[0].flags).toEqual(['OUTSIDE_ROSTER'])
    expect(view.unlinkedClerks).toBeUndefined()
  })
})

describe('buildLiveStaffView — LATE / NO_SHOW / OUTSIDE ROSTER flags', () => {
  it('flags LATE after start + grace, NO_SHOW when grace passed with no overlap, and none before grace', () => {
    const view = base({
      staff: [
        JANE,
        BOB,
        { id: 's3', firstName: 'AMY', lastName: 'LEE' },
        { id: 's4', firstName: 'DAN', lastName: 'FOX' },
      ],
      shifts: [
        { id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '12:00' },
        { id: 'sh2', staffId: 's2', startTime: '08:00', endTime: '12:00' },
        { id: 'sh3', staffId: 's3', startTime: '10:00', endTime: '12:00' },
        { id: 'sh4', staffId: 's4', startTime: '07:00', endTime: '08:00' },
      ],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: new Date(NOW.getTime() - 20 * 60_000),
          clockOut: null,
          isActive: true,
        },
        {
          id: 'c4',
          staffId: 's4',
          clockIn: '2026-12-15T09:00:00.000Z',
          clockOut: null,
          isActive: true,
        },
      ],
    })
    const byId = new Map(view.roster.map((row) => [row.id, row]))
    expect(byId.get('sh1')?.flags).toEqual(['LATE'])
    expect(byId.get('sh2')?.flags).toEqual(['NO_SHOW'])
    // 10:00 start + 10m grace is not passed at 10:00.
    expect(byId.get('sh3')?.flags).toEqual([])
    // Session exists later but does not overlap the 07:00–08:00 shift.
    expect(byId.get('sh4')?.flags).toEqual(['NO_SHOW'])
    const dan = view.clockedIn.find((r) => r.staffId === 's4')!
    expect(dan.flags).toEqual(['OUTSIDE_ROSTER'])
  })

  it('uses half-open overlap and does not mark a clock-in at exactly start + grace as late', () => {
    const graceMs = LIVE_STAFF_LATE_GRACE_MINUTES * 60_000
    const view = base({
      staff: [JANE, BOB],
      shifts: [
        { id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '09:00' },
        { id: 'sh2', staffId: 's2', startTime: '08:00', endTime: '12:00' },
      ],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T09:00:00.000Z',
          clockOut: null,
          isActive: true,
        },
        {
          id: 'c2',
          staffId: 's2',
          clockIn: new Date(new Date('2026-12-15T08:00:00.000Z').getTime() + graceMs),
          clockOut: null,
          isActive: true,
        },
      ],
    })
    const byId = new Map(view.roster.map((row) => [row.id, row]))
    // [09:00, 10:00) does not overlap [08:00, 09:00) → no-show + outside roster.
    expect(byId.get('sh1')?.flags).toEqual(['NO_SHOW'])
    expect(view.clockedIn.find((r) => r.staffId === 's1')?.flags).toEqual(['OUTSIDE_ROSTER'])
    // Exactly at start + grace is not LATE.
    expect(byId.get('sh2')?.flags).toEqual([])
  })

  it('checks OUTSIDE_ROSTER for completed sessions using the clock-out time (not now)', () => {
    const view = base({
      staff: [JANE, BOB],
      shifts: [
        { id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '12:00' },
        { id: 'sh2', staffId: 's2', startTime: '09:00', endTime: '12:00' },
      ],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T07:00:00.000Z',
          clockOut: '2026-12-15T09:00:00.000Z',
          isActive: false,
        },
        {
          id: 'c2',
          staffId: 's2',
          clockIn: '2026-12-15T07:00:00.000Z',
          clockOut: '2026-12-15T08:00:00.000Z',
          isActive: false,
        },
      ],
    })
    // s1's completed 07:00–09:00 overlaps its 08:00–12:00 shift; s2's
    // completed 07:00–08:00 does not overlap its 09:00–12:00 shift.
    const byStaff = new Map(view.clockedIn.map((row) => [row.staffId, row]))
    expect(byStaff.get('s1')).toMatchObject({ status: 'COMPLETED', flags: [] })
    expect(byStaff.get('s2')).toMatchObject({ status: 'COMPLETED', flags: ['OUTSIDE_ROSTER'] })
  })

  it('supports multiple shifts and sessions for one person (earliest overlapping clock-in decides LATE)', () => {
    const view = base({
      staff: [JANE],
      shifts: [
        { id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '12:00' },
        { id: 'sh2', staffId: 's1', startTime: '12:00', endTime: '16:00' },
      ],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T08:05:00.000Z',
          clockOut: '2026-12-15T08:15:00.000Z',
          isActive: false,
        },
        {
          id: 'c2',
          staffId: 's1',
          clockIn: '2026-12-15T09:30:00.000Z',
          clockOut: null,
          isActive: true,
        },
      ],
    })
    const byId = new Map(view.roster.map((row) => [row.id, row]))
    // The first session started within grace; the later one must not make it LATE.
    expect(byId.get('sh1')?.flags).toEqual([])
    // No session overlaps the 12:00–16:00 shift (now is 10:00, grace passed? start 12:00 is future → no flag).
    expect(byId.get('sh2')?.flags).toEqual([])
  })
})

describe('buildLiveStaffView — clerk sales, SPLH and unlinked clerks', () => {
  it('matches clerks case-insensitively, reports attributed sales, SPLH and unlinked count', () => {
    const view = base({
      staff: [
        JANE,
        BOB,
        { id: 's3', firstName: 'UNLINKED', lastName: 'STAFF' },
        { id: 's4', firstName: 'DUP', lastName: 'ONE', swiftPosId: 'DUP' },
        { id: 's5', firstName: 'DUP', lastName: 'TWO', swiftPosId: 'dup' },
      ],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
        {
          id: 'c2',
          staffId: 's2',
          clockIn: '2026-12-15T09:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
      sales: {
        rows: [
          { clerkId: 'cl1', label: 'Jane', gross: 100, net: 86.96, receipts: 5 },
          { clerkId: 'CL2', label: 'Bob', gross: 60, net: 52.17, receipts: 2 },
          { clerkId: 'cl3', label: 'Unlinked', gross: 40, net: 34.78, receipts: 1 },
          { clerkId: 'dup', label: 'Duplicate', gross: 10, net: 8.7, receipts: 1 },
        ],
        totals: { gross: 210, net: 182.61, receipts: 9 },
        truncated: true,
        fetchedAt: '2026-12-15T09:59:00.000Z',
      },
      lookups: [
        { clerkId: 'CL1', name: 'Jane' },
        { clerkId: 'cl2', name: 'Bob' },
        { clerkId: 'CL3', name: 'Unlinked' },
        { clerkId: 'DUP', name: 'Duplicate' },
      ],
    })

    expect(view.sales).toMatchObject({
      gross: 210,
      net: 182.61,
      receipts: 9,
      attributedGross: 160,
      truncated: true,
      fetchedAt: '2026-12-15T09:59:00.000Z',
      // 160 attributed / 3 actual paid hours
      splh: 53.33,
    })
    expect(view.sales?.rows).toEqual([
      {
        clerkId: 'cl1',
        label: 'Jane',
        staffId: 's1',
        staffName: 'JANE DOE',
        gross: 100,
        net: 86.96,
        receipts: 5,
        splh: 50,
      },
      {
        clerkId: 'CL2',
        label: 'Bob',
        staffId: 's2',
        staffName: 'BOB SMITH',
        gross: 60,
        net: 52.17,
        receipts: 2,
        splh: 60,
      },
    ])
    // CL3 is not linked to any staff swiftPosId.
    expect(view.unlinkedClerks).toBe(1)
    // Labour % uses total sales (60 / 210).
    expect(view.totals.labourPercent).toBe(28.57)
  })

  it('returns null SPLH when actual hours are zero and falls back to summed totals when absent', () => {
    const view = base({
      sales: {
        rows: [{ clerkId: 'CL1', label: 'Jane', gross: '25', net: '20', receipts: 2 } as never],
      },
    })
    expect(view.sales).toMatchObject({ gross: 25, net: 20, receipts: 2, splh: null })
    expect(view.sales?.rows[0].splh).toBeNull()
    // Actual cost is 0 with no clocks, so labour % is 0% of the known sales.
    expect(view.totals.labourPercent).toBe(0)
  })

  it('excludes ignored clerk ids from the unlinked count and unmatched timeclock clerks (#444)', () => {
    const view = base({
      staff: [JANE],
      lookups: [
        { clerkId: 'CL1', name: 'Jane' },
        { clerkId: 'CL3', name: 'Unlinked' },
        { clerkId: 'API', name: 'API login' },
      ],
      ignoredClerkIds: [' api ', 'CL3'],
      timeClock: {
        status: 'OK',
        unmatchedClerks: [
          {
            clerk: 'api',
            clerkName: 'API login',
            sources: ['live'],
            reason: 'UNMATCHED',
            candidateCount: 0,
          },
          {
            clerk: '55',
            clerkName: 'NEW PERSON',
            sources: ['live'],
            reason: 'UNMATCHED',
            candidateCount: 0,
          },
        ],
      },
    })
    expect(view.unlinkedClerks).toBe(0)
    expect(view.timeClock?.unmatchedClerks?.map((clerk) => clerk.clerk)).toEqual(['55'])
  })
})

describe('buildLiveStaffView — SwiftPOS clocks (#419)', () => {
  it('turns SwiftPOS LIVE/SNAPSHOT clocks into clocked-in rows with source, break state, location and role', () => {
    const view = base({
      swiftPosClocks: [
        {
          key: 'live-1',
          staffId: 's1',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 30,
          breakState: 'ON_BREAK',
          breakSinceLocal: '09:30',
          role: 'BARISTA',
          locationName: 'MAIN BAR',
          payRate: 99,
        },
        {
          key: 'snap-2',
          staffId: 's2',
          source: 'SNAPSHOT',
          clockIn: '2026-12-15T09:00:00.000Z',
          breaksMinutes: 0,
          breakState: 'WORKING',
          role: 'FLOOR',
        },
      ],
      shifts: [{ id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '16:00' }],
    })
    expect(view.clockedIn).toHaveLength(2)
    const jane = view.clockedIn.find((row) => row.staffId === 's1')!
    expect(jane).toMatchObject({
      id: 'swiftpos:live:live-1',
      source: 'SWIFTPOS',
      posSource: 'LIVE',
      breakState: 'ON_BREAK',
      breakSinceLocal: '09:30',
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      clockInLocal: '08:00',
      elapsedHours: 2,
      paidHours: 1.5,
      // Role BARISTA matches position p1 → StaffPosition override 25 wins over
      // Position 30, Staff 20 and the vendor payRate 99.
      hourlyRate: 25,
      estimatedCost: 37.5,
      flags: [],
    })
    const bob = view.clockedIn.find((row) => row.staffId === 's2')!
    expect(bob).toMatchObject({
      id: 'swiftpos:live:snap-2',
      source: 'SWIFTPOS',
      posSource: 'SNAPSHOT',
      breakState: 'WORKING',
      role: 'FLOOR',
      locationName: null,
      flags: ['OUTSIDE_ROSTER'],
    })
  })

  it('uses the vendor payRate only when the HOSPO rate resolves null', () => {
    const noRate: LiveStaffPerson = { id: 's9', firstName: 'NO', lastName: 'RATE', swiftPosId: 'CL9' }
    const view = base({
      staff: [noRate],
      swiftPosClocks: [
        {
          key: 'k9',
          staffId: 's9',
          source: 'COMMITTED',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 0,
          payRate: 24.5,
        },
      ],
    })
    expect(view.clockedIn[0]).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      hourlyRate: 24.5,
      estimatedCost: 49,
    })
  })

  it('resolves a shared person\'s same-named role using the venue-owned position only (#483)', () => {
    const sharedPerson: LiveStaffPerson = {
      id: 's-shared',
      firstName: 'SHARED',
      lastName: 'PERSON',
      hourlyRate: 20,
      swiftPosId: 'CL5',
      positions: [
        // Same role name at two venues — the other venue's role must not
        // compete (or be picked) for this venue's clock.
        { positionId: 'p-other', positionRate: 40, positionName: 'BARISTA', positionVenueId: 'v-other' },
        { positionId: 'p-v1', positionRate: 26, positionName: 'BARISTA', positionVenueId: 'v1' },
      ],
    }
    const view = base({
      venueId: 'v1',
      staff: [sharedPerson],
      swiftPosClocks: [
        {
          key: 'k-shared',
          staffId: 's-shared',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 0,
          role: 'BARISTA',
          payRate: 99,
        },
      ],
    })
    expect(view.clockedIn).toHaveLength(1)
    expect(view.clockedIn[0]).toMatchObject({ hourlyRate: 26, estimatedCost: 52 })

    // A role that only exists at another venue never matches — base Staff rate.
    const otherOnly: LiveStaffPerson = {
      id: 's-other',
      firstName: 'OTHER',
      lastName: 'ROLE',
      hourlyRate: 20,
      swiftPosId: 'CL6',
      positions: [
        { positionId: 'p-other', positionRate: 40, positionName: 'BARTENDER', positionVenueId: 'v-other' },
      ],
    }
    const otherView = base({
      venueId: 'v1',
      staff: [otherOnly],
      swiftPosClocks: [
        {
          key: 'k-other',
          staffId: 's-other',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 0,
          role: 'BARTENDER',
        },
      ],
    })
    expect(otherView.clockedIn[0]).toMatchObject({ hourlyRate: 20 })
  })

  it('lets a local active HOSPO clock win over an active SwiftPOS row but keeps a completed SwiftPOS session', () => {
    const view = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
      swiftPosClocks: [
        {
          key: 'live-1',
          staffId: 's1',
          source: 'LIVE',
          clockIn: '2026-12-15T08:30:00.000Z',
          breaksMinutes: 0,
          breakState: 'WORKING',
        },
        {
          key: 'done-1',
          staffId: 's1',
          source: 'COMMITTED',
          clockIn: '2026-12-15T06:30:00.000Z',
          clockOut: '2026-12-15T07:30:00.000Z',
          breaksMinutes: 0,
        },
      ],
    })
    expect(view.clockedIn).toHaveLength(2)
    const active = view.clockedIn.find((row) => row.id === 'c1')!
    expect(active).toMatchObject({ source: 'HOSPO', status: 'ACTIVE' })
    const completed = view.clockedIn.find((row) => row.id === 'swiftpos:committed:done-1')!
    expect(completed).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      status: 'COMPLETED',
      clockInLocal: '06:30',
      clockOutLocal: '07:30',
      paidHours: 1,
      hourlyRate: 20,
      estimatedCost: 20,
    })
    // The active SwiftPOS row (live-1) was dropped; local 2h + completed 1h.
    expect(view.totals.actualHours).toBe(3)
    expect(view.totals.actualCost).toBe(60)
  })

  it('keeps multiple completed SwiftPOS sessions (split shifts) and only one active row per person', () => {
    const view = base({
      swiftPosClocks: [
        {
          key: 'split-1',
          staffId: 's2',
          source: 'COMMITTED',
          clockIn: '2026-12-15T06:30:00.000Z',
          clockOut: '2026-12-15T07:30:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'split-2',
          staffId: 's2',
          source: 'COMMITTED',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: '2026-12-15T09:00:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'active-old',
          staffId: 's2',
          source: 'COMMITTED',
          clockIn: '2026-12-15T09:00:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'active-live',
          staffId: 's2',
          source: 'LIVE',
          clockIn: '2026-12-15T09:30:00.000Z',
          breaksMinutes: 0,
          breakState: 'WORKING',
        },
      ],
    })
    const completed = view.clockedIn.filter((row) => row.status === 'COMPLETED')
    const active = view.clockedIn.filter((row) => row.status === 'ACTIVE')
    expect(completed.map((row) => row.id).sort()).toEqual([
      'swiftpos:committed:split-1',
      'swiftpos:committed:split-2',
    ])
    // Two active SwiftPOS rows for one person collapse to the highest-priority
    // source (LIVE over COMMITTED).
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({
      id: 'swiftpos:live:active-live',
      posSource: 'LIVE',
      status: 'ACTIVE',
    })
    // Completed 2h + active 0.5h at the $20 base rate.
    expect(view.totals.actualHours).toBe(2.5)
    expect(view.totals.actualCost).toBe(50)
  })

  it('lists completed SwiftPOS finished Touch sessions read-only with awaitingCommit + clock-out', () => {
    const view = base({
      swiftPosClocks: [
        {
          key: 'fin-1',
          staffId: 's2',
          source: 'SNAPSHOT',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: '2026-12-15T09:30:00.000Z',
          awaitingCommit: true,
          breaksMinutes: 30,
          role: 'FLOOR',
        },
      ],
    })
    expect(view.clockedIn).toHaveLength(1)
    expect(view.clockedIn[0]).toMatchObject({
      id: 'swiftpos:live:fin-1',
      source: 'SWIFTPOS',
      posSource: 'SNAPSHOT',
      status: 'COMPLETED',
      awaitingCommit: true,
      clockOutAt: '2026-12-15T09:30:00.000Z',
      clockOutLocal: '09:30',
      elapsedHours: 1.5,
      paidHours: 1,
      estimatedCost: 20,
      breakState: null,
      breakSinceLocal: null,
    })
  })

  it('collapses duplicate vendor keys preferring LIVE over COMMITTED and keeps one row per staff', () => {
    const view = base({
      swiftPosClocks: [
        {
          key: 'k1',
          staffId: 's1',
          source: 'COMMITTED',
          clockIn: '2026-12-15T07:00:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'k1',
          staffId: 's1',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'k2',
          staffId: 's1',
          source: 'SNAPSHOT',
          clockIn: '2026-12-15T09:00:00.000Z',
          breaksMinutes: 0,
        },
      ],
    })
    expect(view.clockedIn).toHaveLength(1)
    expect(view.clockedIn[0]).toMatchObject({
      id: 'swiftpos:live:k1',
      source: 'SWIFTPOS',
      posSource: 'LIVE',
    })
    expect(view.totals.actualHours).toBe(2)
  })

  it('keeps a committed open row with its committed id and skips an invalid clock-in', () => {
    const view = base({
      swiftPosClocks: [
        {
          key: 'c-9',
          staffId: 's2',
          source: 'COMMITTED',
          clockIn: '2026-12-15T09:00:00.000Z',
          breaksMinutes: 0,
          breakState: 'WORKING',
        },
        { key: 'bad', staffId: 's1', source: 'LIVE', clockIn: 'not a date' },
      ],
    })
    expect(view.clockedIn).toHaveLength(1)
    expect(view.clockedIn[0]).toMatchObject({
      id: 'swiftpos:committed:c-9',
      source: 'SWIFTPOS',
      posSource: 'COMMITTED',
      breakState: 'WORKING',
    })
  })

  it('clears NO_SHOW, sets LATE and includes SwiftPOS hours once in totals, SPLH and labour %', () => {
    const view = base({
      shifts: [
        { id: 'sh1', staffId: 's1', startTime: '08:00', endTime: '12:00' },
        { id: 'sh2', staffId: 's2', startTime: '08:00', endTime: '12:00' },
      ],
      swiftPosClocks: [
        {
          key: 'k1',
          staffId: 's1',
          source: 'LIVE',
          clockIn: '2026-12-15T08:30:00.000Z',
          breaksMinutes: 0,
        },
        {
          key: 'k2',
          staffId: 's2',
          source: 'LIVE',
          clockIn: '2026-12-15T08:05:00.000Z',
          breaksMinutes: 0,
        },
      ],
      sales: {
        rows: [{ clerkId: 'CL1', label: 'Jane', gross: 120, net: 104.35, receipts: 3 }],
        totals: { gross: 200, net: 173.91, receipts: 5 },
      },
    })
    const byId = new Map(view.roster.map((row) => [row.id, row]))
    expect(byId.get('sh1')?.flags).toEqual(['LATE'])
    expect(byId.get('sh2')?.flags).toEqual([])
    // s1 08:30→10:00 = 1.5h, s2 08:05→10:00 = 1.9167h → 3.4167h at $20/h.
    expect(view.totals.actualHours).toBe(3.42)
    expect(view.totals.actualCost).toBe(68.33)
    expect(view.sales?.splh).toBe(35.12)
    expect(view.totals.labourPercent).toBe(34.17)
  })
})

describe('stripLiveStaffView — server-side permission stripping', () => {
  const full = base({
    clocks: [
      {
        id: 'c1',
        staffId: 's1',
        positionId: 'p1',
        clockIn: '2026-12-15T08:00:00.000Z',
        clockOut: null,
        isActive: true,
        breaksMinutes: 0,
      },
    ],
    shifts: [
      { id: 'sh1', staffId: 's1', positionId: 'p1', startTime: '08:00', endTime: '16:00' },
    ],
    sales: {
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 86.96, receipts: 3 }],
      totals: { gross: 100, net: 86.96, receipts: 3 },
    },
    lookups: [{ clerkId: 'CL1', name: 'Jane' }],
  })

  function keys(value: unknown, out: string[] = []): string[] {
    if (!value || typeof value !== 'object') return out
    if (Array.isArray(value)) {
      for (const item of value) keys(item, out)
      return out
    }
    for (const [key, child] of Object.entries(value)) {
      out.push(key)
      keys(child, out)
    }
    return out
  }

  it('removes every wage field and labour % without team.payroll.view', () => {
    const access: LiveStaffAccess = {
      clocks: true,
      roster: true,
      wages: false,
      pos: true,
      staff: false,
    }
    const stripped = stripLiveStaffView(full, access)
    const allKeys = keys(stripped)
    for (const forbidden of [
      'hourlyRate',
      'estimatedCost',
      'plannedCost',
      'rosteredCost',
      'actualCost',
      'varianceCost',
      'labourPercent',
    ]) {
      expect(allKeys).not.toContain(forbidden)
    }
    expect(stripped.clockedIn).toHaveLength(1)
    expect(stripped.roster).toHaveLength(1)
    expect(stripped.totals.rosteredHours).toBe(8)
    expect(stripped.totals.actualHours).toBe(2)
    expect(stripped.totals.varianceHours).toBe(-6)
    expect(stripped.sales?.rows).toHaveLength(1)
    // No team.staff.view → unlinked count is absent.
    expect(stripped.unlinkedClerks).toBeUndefined()
    expect('unlinkedClerks' in stripped).toBe(false)
  })

  it('omits clock and roster sections and fields without their grants', () => {
    const stripped = stripLiveStaffView(full, {
      clocks: false,
      roster: false,
      wages: false,
      pos: false,
      staff: false,
    })
    expect(stripped.clockedIn).toEqual([])
    expect(stripped.roster).toEqual([])
    expect(stripped.totals).toEqual({})
    expect(stripped.sales).toBeNull()
    expect(stripped.posStatus).toBe('NO_ACCESS')
    expect(stripped.unlinkedClerks).toBeUndefined()
    expect(stripped.access).toEqual({
      clocks: false,
      roster: false,
      wages: false,
      pos: false,
      staff: false,
    })
  })

  it('removes POS sales without ops.inventory.view but keeps permitted clock/roster data', () => {
    const stripped = stripLiveStaffView(full, {
      clocks: true,
      roster: false,
      wages: false,
      pos: false,
      staff: true,
    })
    expect(stripped.sales).toBeNull()
    expect(stripped.roster).toEqual([])
    expect(stripped.clockedIn).toHaveLength(1)
    expect(stripped.totals.actualHours).toBe(2)
    expect(stripped.totals.rosteredHours).toBeUndefined()
    expect(stripped.unlinkedClerks).toBe(0)
  })

  it('omits labour % without ops.inventory.view even when wages and clocks are granted', () => {
    const stripped = stripLiveStaffView(full, {
      clocks: true,
      roster: false,
      wages: true,
      pos: false,
      staff: false,
    })
    expect(stripped.sales).toBeNull()
    expect('labourPercent' in stripped.totals).toBe(false)
    // Other permitted wage fields remain visible.
    expect(stripped.totals.actualCost).toBe(50)
    expect(stripped.clockedIn[0].estimatedCost).toBe(50)
  })

  it('keeps timeClock with team.clocks.view and omits it without (still stripping wages)', () => {
    const timeClock: LiveStaffTimeClockState = {
      status: 'OK',
      touchState: 'live',
      liveCount: 1,
      committedOpenCount: 0,
      matchedCount: 1,
      truncatedLive: false,
      unmatchedClerks: [
        {
          clerk: '55',
          clerkName: 'NEW PERSON',
          sources: ['live'],
          reason: 'UNMATCHED',
          candidateCount: 0,
        },
      ],
    }
    const withClock = base({
      swiftPosClocks: [
        {
          key: 'live-1',
          staffId: 's1',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          breaksMinutes: 0,
          breakState: 'ON_BREAK',
          breakSinceLocal: '09:30',
          locationName: 'MAIN BAR',
        },
      ],
      timeClock,
    })
    const kept = stripLiveStaffView(withClock, {
      clocks: true,
      roster: true,
      wages: false,
      pos: false,
      staff: false,
    })
    expect(kept.timeClock).toMatchObject({ status: 'OK', touchState: 'live', matchedCount: 1 })
    expect(kept.timeClock?.unmatchedClerks).toEqual(timeClock.unmatchedClerks)
    expect(kept.clockedIn[0]).toMatchObject({
      source: 'SWIFTPOS',
      posSource: 'LIVE',
      breakState: 'ON_BREAK',
      breakSinceLocal: '09:30',
      locationName: 'MAIN BAR',
    })
    expect(keys(kept)).not.toContain('hourlyRate')

    const dropped = stripLiveStaffView(withClock, {
      clocks: false,
      roster: true,
      wages: true,
      pos: false,
      staff: false,
    })
    expect('timeClock' in dropped).toBe(false)
    expect(dropped.clockedIn).toEqual([])
  })

  it('copies vendorCode through buildLiveStaffView and stripLiveStaffView (#427)', () => {
    const built = base({
      timeClock: {
        status: 'AUTH_FAILED',
        vendorCode: 'SCOPE_DENIED',
        message: 'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)',
      },
    })
    expect(built.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
    })
    const kept = stripLiveStaffView(built, {
      clocks: true,
      roster: false,
      wages: false,
      pos: false,
      staff: false,
    })
    expect(kept.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
      message: 'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED)',
    })
  })

  it('copies skipped location counts through build/strip and parses them tolerantly (#483)', () => {
    const built = base({
      timeClock: {
        status: 'OK',
        touchState: 'live',
        matchedCount: 1,
        outOfLocationCount: 2,
        unmappedLocationCount: 1,
      },
    })
    expect(built.timeClock).toMatchObject({ outOfLocationCount: 2, unmappedLocationCount: 1 })
    const kept = stripLiveStaffView(built, {
      clocks: true,
      roster: false,
      wages: false,
      pos: false,
      staff: false,
    })
    expect(kept.timeClock).toMatchObject({ outOfLocationCount: 2, unmappedLocationCount: 1 })
    const parsed = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: NOW.toISOString(),
      fetchedAt: null,
      posStatus: 'NOT_CONNECTED',
      access: { clocks: true, roster: false, wages: false, pos: false, staff: false },
      clockedIn: [],
      roster: [],
      totals: {},
      sales: null,
      timeClock: { status: 'OK', outOfLocationCount: 2, unmappedLocationCount: 1 },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.timeClock).toMatchObject({ outOfLocationCount: 2, unmappedLocationCount: 1 })
    }
  })

  it('omits labour % when no sales are available even with every permission', () => {
    const noSales = base({
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: null,
          isActive: true,
          breaksMinutes: 0,
        },
      ],
    })
    const stripped = stripLiveStaffView(noSales, {
      clocks: true,
      roster: true,
      wages: true,
      pos: true,
      staff: true,
    })
    expect(stripped.sales).toBeNull()
    expect('labourPercent' in stripped.totals).toBe(false)
    expect(stripped.totals.actualCost).toBe(50)
  })
})

describe('buildLiveStaffView — unconfirmed sales in labour % (#629)', () => {
  const ACTUAL_CLOCKS = [
    {
      id: 'c1',
      staffId: 's1',
      positionId: 'p1',
      clockIn: '2026-12-15T08:00:00.000Z',
      clockOut: null,
      isActive: true,
      breaksMinutes: 0,
    },
  ]

  function keys(value: unknown, out: string[] = []): string[] {
    if (!value || typeof value !== 'object') return out
    if (Array.isArray(value)) {
      for (const item of value) keys(item, out)
      return out
    }
    for (const [key, child] of Object.entries(value)) {
      out.push(key)
      keys(child, out)
    }
    return out
  }

  it('keeps confirmed labour % and adds a predicted % including usable pending sales', () => {
    const view = base({
      clocks: ACTUAL_CLOCKS,
      sales: { rows: [], totals: { gross: 200, net: 173.91, receipts: 5 } },
      pendingSales: { total: 50, available: true, freshnessLevel: 'LIVE' },
    })
    // 2h × $25 = $50 cost; confirmed 50/200 = 25%; predicted 50/(200+50) = 20%.
    expect(view.totals.labourPercent).toBe(25)
    expect(view.totals.unconfirmedSalesGross).toBe(50)
    expect(view.totals.labourPercentIncludingUnconfirmed).toBe(20)
  })

  it('predicts from pending when confirmed gross is zero, and returns null for a zero denominator', () => {
    const pendingOnly = base({
      clocks: ACTUAL_CLOCKS,
      sales: { rows: [], totals: { gross: 0, net: 0, receipts: 0 } },
      pendingSales: { total: 200, available: true, freshnessLevel: 'LIVE' },
    })
    expect(pendingOnly.totals.labourPercent).toBeNull()
    expect(pendingOnly.totals.unconfirmedSalesGross).toBe(200)
    expect(pendingOnly.totals.labourPercentIncludingUnconfirmed).toBe(25)

    const zero = base({
      clocks: ACTUAL_CLOCKS,
      sales: { rows: [], totals: { gross: 0, net: 0, receipts: 0 } },
      pendingSales: { total: 0, available: true, freshnessLevel: 'LIVE' },
    })
    expect(zero.totals.labourPercent).toBeNull()
    expect(zero.totals.unconfirmedSalesGross).toBe(0)
    expect('labourPercentIncludingUnconfirmed' in zero.totals).toBe(true)
    expect(zero.totals.labourPercentIncludingUnconfirmed).toBeNull()
  })

  it('omits the predicted fields when pending is unavailable, stale, snapshot, unknown or absent', () => {
    const cases = [
      { total: 100, available: false, freshnessLevel: 'LIVE' },
      { total: 100, available: true, freshnessLevel: 'STALE' },
      { total: 100, available: true, freshnessLevel: 'SNAPSHOT' },
      { total: 100, available: true, freshnessLevel: 'UNKNOWN' },
      { total: 100, available: true, freshnessLevel: null },
      null,
      undefined,
    ]
    for (const pendingSales of cases) {
      const view = base({
        clocks: ACTUAL_CLOCKS,
        sales: { rows: [], totals: { gross: 200, net: 173.91, receipts: 5 } },
        pendingSales,
      })
      expect(view.totals.labourPercent).toBe(25)
      expect('labourPercentIncludingUnconfirmed' in view.totals).toBe(false)
      expect('unconfirmedSalesGross' in view.totals).toBe(false)
    }
  })

  it('omits the predicted fields when there is no confirmed sales input', () => {
    const view = base({
      clocks: ACTUAL_CLOCKS,
      pendingSales: { total: 50, available: true, freshnessLevel: 'LIVE' },
    })
    expect(view.sales).toBeNull()
    expect(view.totals.labourPercent).toBeNull()
    expect('labourPercentIncludingUnconfirmed' in view.totals).toBe(false)
    expect('unconfirmedSalesGross' in view.totals).toBe(false)
  })

  it('strips both additive fields under the existing wages + clocks + pos gate', () => {
    const built = base({
      clocks: ACTUAL_CLOCKS,
      sales: { rows: [], totals: { gross: 200, net: 173.91, receipts: 5 } },
      pendingSales: { total: 50, available: true, freshnessLevel: 'LIVE' },
    })
    const kept = stripLiveStaffView(built, ALL_ACCESS)
    expect(kept.totals).toMatchObject({
      labourPercent: 25,
      labourPercentIncludingUnconfirmed: 20,
      unconfirmedSalesGross: 50,
    })
    for (const access of [
      { ...ALL_ACCESS, wages: false },
      { ...ALL_ACCESS, clocks: false },
      { ...ALL_ACCESS, pos: false },
    ]) {
      const stripped = stripLiveStaffView(built, access)
      const allKeys = keys(stripped)
      expect(allKeys).not.toContain('labourPercent')
      expect(allKeys).not.toContain('labourPercentIncludingUnconfirmed')
      expect(allKeys).not.toContain('unconfirmedSalesGross')
    }
    const zero = base({
      clocks: ACTUAL_CLOCKS,
      sales: { rows: [], totals: { gross: 0, net: 0, receipts: 0 } },
      pendingSales: { total: 0, available: true, freshnessLevel: 'LIVE' },
    })
    const strippedZero = stripLiveStaffView(zero, ALL_ACCESS)
    expect('labourPercentIncludingUnconfirmed' in strippedZero.totals).toBe(true)
    expect(strippedZero.totals.labourPercentIncludingUnconfirmed).toBeNull()
  })

  it('carries the additive totals through compactLiveStaffView', () => {
    const compact = compactLiveStaffView(
      base({
        clocks: ACTUAL_CLOCKS,
        sales: { rows: [], totals: { gross: 200, net: 173.91, receipts: 5 } },
        pendingSales: { total: 50, available: true, freshnessLevel: 'LIVE' },
      }),
    )
    expect(compact.totals).toMatchObject({
      labourPercent: 25,
      labourPercentIncludingUnconfirmed: 20,
      unconfirmedSalesGross: 50,
    })
  })
})

describe('parseLiveStaffResponse', () => {
  it('parses the additive unconfirmed labour % totals and leaves legacy payloads unchanged (#629)', () => {
    const basePayload = {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: NOW.toISOString(),
      fetchedAt: null,
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      clockedIn: [],
      roster: [],
      sales: null,
    }
    const parsed = parseLiveStaffResponse(200, {
      ...basePayload,
      totals: {
        actualCost: 50,
        labourPercent: 25,
        labourPercentIncludingUnconfirmed: 20,
        unconfirmedSalesGross: 50,
      },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.totals).toEqual({
        actualCost: 50,
        labourPercent: 25,
        labourPercentIncludingUnconfirmed: 20,
        unconfirmedSalesGross: 50,
      })
    }
    const legacy = parseLiveStaffResponse(200, {
      ...basePayload,
      totals: { actualCost: 50, labourPercent: 25 },
    })
    expect(legacy.status).toBe('OK')
    if (legacy.status === 'OK') {
      expect(legacy.view.totals).toEqual({ actualCost: 50, labourPercent: 25 })
    }
    const predictedNull = parseLiveStaffResponse(200, {
      ...basePayload,
      totals: {
        actualCost: 50,
        labourPercent: null,
        labourPercentIncludingUnconfirmed: null,
        unconfirmedSalesGross: 0,
      },
    })
    expect(predictedNull.status).toBe('OK')
    if (predictedNull.status === 'OK') {
      expect(predictedNull.view.totals).toEqual({
        actualCost: 50,
        labourPercent: null,
        labourPercentIncludingUnconfirmed: null,
        unconfirmedSalesGross: 0,
      })
    }
  })

  it('parses an OK view and preserves permitted/omitted fields', () => {
    const result = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      fetchedAt: '2026-12-15T09:59:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: false, pos: true, staff: true },
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 2,
          flags: [],
        },
      ],
      roster: [],
      totals: { rosteredHours: 0, actualHours: 2, varianceHours: 2 },
      sales: null,
      unlinkedClerks: 2,
    })
    expect(result.status).toBe('OK')
    if (result.status === 'OK') {
      expect(result.view.clockedIn[0]).toMatchObject({ name: 'JANE DOE', elapsedHours: 2 })
      expect(result.view.access.wages).toBe(false)
      expect(result.view.unlinkedClerks).toBe(2)
      expect(result.view.posStatus).toBe('OK')
    }
  })

  it('parses SwiftPOS clock rows and the timeClock state, and defaults old payloads to HOSPO', () => {
    const parsed = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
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
          flags: [],
        },
      ],
      roster: [],
      totals: { actualHours: 2 },
      sales: null,
      timeClock: {
        status: 'OK',
        touchState: 'snapshot',
        touchNote: 'fallback',
        fetchedAt: '2026-12-15T09:59:00.000Z',
        liveCount: 1,
        committedOpenCount: 0,
        matchedCount: 1,
        truncatedLive: true,
        unmatchedClerks: [
          {
            clerk: '55',
            clerkName: 'NEW PERSON',
            sources: ['live'],
            reason: 'UNMATCHED',
            candidateCount: 0,
          },
        ],
      },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.clockedIn[0]).toMatchObject({
        source: 'SWIFTPOS',
        posSource: 'LIVE',
        breakState: 'ON_BREAK',
        breakSinceLocal: '09:30',
        locationName: 'MAIN BAR',
      })
      expect(parsed.view.timeClock).toMatchObject({
        status: 'OK',
        touchState: 'snapshot',
        touchNote: 'fallback',
        matchedCount: 1,
        truncatedLive: true,
      })
      expect(parsed.view.timeClock?.unmatchedClerks).toHaveLength(1)
    }

    const old = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: false, pos: false, staff: false },
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: null,
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 2,
          flags: [],
        },
      ],
      roster: [],
      totals: { actualHours: 2 },
      sales: null,
    })
    expect(old.status).toBe('OK')
    if (old.status === 'OK') {
      expect(old.view.clockedIn[0].source).toBe('HOSPO')
      expect(old.view.clockedIn[0].posSource).toBeUndefined()
      expect(old.view.timeClock).toBeUndefined()
    }
  })

  it('round-trips tradingDay, completed/awaiting-commit row fields and timeclock counts (#627)', () => {
    const built = base({
      swiftPosClocks: [
        {
          key: 'fin-1',
          staffId: 's2',
          source: 'LIVE',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: '2026-12-15T09:00:00.000Z',
          awaitingCommit: true,
          breaksMinutes: 0,
        },
      ],
      timeClock: {
        status: 'OK',
        liveCount: 0,
        committedOpenCount: 0,
        committedClosedCount: 1,
        finishedCount: 2,
        matchedCount: 3,
      },
    })
    const stripped = stripLiveStaffView(built, {
      clocks: true,
      roster: true,
      wages: true,
      pos: false,
      staff: false,
    })
    expect(stripped.tradingDay).toEqual(built.tradingDay)
    expect(stripped.clockedIn[0]).toMatchObject({
      status: 'COMPLETED',
      awaitingCommit: true,
      clockOutAt: '2026-12-15T09:00:00.000Z',
      clockOutLocal: '09:00',
    })
    expect(stripped.timeClock).toMatchObject({
      status: 'OK',
      committedClosedCount: 1,
      finishedCount: 2,
      matchedCount: 3,
    })

    const parsed = parseLiveStaffResponse(200, stripped)
    expect(parsed.status).toBe('OK')
    if (parsed.status !== 'OK') return
    expect(parsed.view.tradingDay).toEqual(stripped.tradingDay)
    expect(parsed.view.clockedIn[0]).toMatchObject({
      status: 'COMPLETED',
      awaitingCommit: true,
      clockOutAt: '2026-12-15T09:00:00.000Z',
      clockOutLocal: '09:00',
      posSource: 'LIVE',
      estimatedCost: 20,
    })
    expect(parsed.view.timeClock).toMatchObject({
      committedClosedCount: 1,
      finishedCount: 2,
    })

    // Older payloads: rows default to ACTIVE and tradingDay falls back to the
    // date + default 06:00 boundary.
    const old = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: false, wages: true, pos: false, staff: false },
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: null,
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 2,
          flags: [],
        },
      ],
      roster: [],
      totals: { actualHours: 2 },
      sales: null,
    })
    expect(old.status).toBe('OK')
    if (old.status === 'OK') {
      expect(old.view.tradingDay).toEqual({
        date: '2026-12-15',
        start: '06:00',
        label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
      })
      expect(old.view.clockedIn[0].status).toBe('ACTIVE')
      expect(old.view.clockedIn[0].clockOutAt).toBeUndefined()
      expect(old.view.clockedIn[0].awaitingCommit).toBeUndefined()
    }
  })

  it('parses a known timeClock vendorCode, drops unknown codes and keeps old payloads parseable (#427)', () => {
    const payload = (timeClock: unknown) => ({
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: false, wages: false, pos: false, staff: false },
      clockedIn: [],
      roster: [],
      totals: {},
      sales: null,
      timeClock,
    })

    const known = parseLiveStaffResponse(
      200,
      payload({ status: 'AUTH_FAILED', vendorCode: 'SCOPE_DENIED', message: 'scope copy' }),
    )
    expect(known.status).toBe('OK')
    if (known.status === 'OK') {
      expect(known.view.timeClock).toMatchObject({
        status: 'AUTH_FAILED',
        vendorCode: 'SCOPE_DENIED',
        message: 'scope copy',
      })
    }

    const unknown = parseLiveStaffResponse(
      200,
      payload({ status: 'AUTH_FAILED', vendorCode: 'SOMETHING_NEW' }),
    )
    expect(unknown.status).toBe('OK')
    if (unknown.status === 'OK') {
      expect(unknown.view.timeClock?.vendorCode).toBeNull()
    }

    const old = parseLiveStaffResponse(
      200,
      payload({ status: 'AUTH_FAILED', message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN' }),
    )
    expect(old.status).toBe('OK')
    if (old.status === 'OK') {
      expect(old.view.timeClock).toMatchObject({
        status: 'AUTH_FAILED',
        message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      })
      expect('vendorCode' in (old.view.timeClock ?? {})).toBe(false)
    }
  })

  it('maps needsVenue / VENUE_REQUIRED, auth errors and failures', () => {
    expect(
      parseLiveStaffResponse(200, {
        needsVenue: true,
        code: 'VENUE_REQUIRED',
        error: 'SELECT A VENUE IN THE LEFT PANEL',
      }),
    ).toEqual({ status: 'NEEDS_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' })
    expect(parseLiveStaffResponse(400, { code: 'VENUE_REQUIRED' })).toEqual({
      status: 'NEEDS_VENUE',
      message: 'SELECT A VENUE IN THE LEFT PANEL',
    })
    expect(parseLiveStaffResponse(401, { error: 'Unauthorized' })).toEqual({ status: 'NO_ACCESS' })
    expect(parseLiveStaffResponse(403, { error: 'Forbidden' })).toEqual({ status: 'NO_ACCESS' })
    expect(parseLiveStaffResponse(500, { error: 'COULD NOT LOAD LIVE STAFF' })).toEqual({
      status: 'ERROR',
      message: 'COULD NOT LOAD LIVE STAFF',
    })
    expect(parseLiveStaffResponse(200, null)).toEqual({
      status: 'ERROR',
      message: 'COULD NOT LOAD LIVE STAFF',
    })
  })
})

describe('live staff location filter fields (#443)', () => {
  it('carries appliedLocations, untaggedSwiftPosClocks and sales partial through build/strip/parse', () => {
    const view = base({
      appliedLocations: [2, 1, 1],
      untaggedSwiftPosClocks: 2,
      sales: {
        rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 87, receipts: 2 }],
        totals: { gross: 100, net: 87, receipts: 2 },
        truncated: false,
        partial: true,
        fetchedAt: '2026-12-15T09:55:00.000Z',
      },
    })
    expect(view.appliedLocations).toEqual([1, 2])
    expect(view.untaggedSwiftPosClocks).toBe(2)
    expect(view.sales?.partial).toBe(true)

    const stripped = stripLiveStaffView(view, {
      clocks: true,
      roster: true,
      wages: false,
      pos: true,
      staff: true,
    })
    expect(stripped.appliedLocations).toEqual([1, 2])
    expect(stripped.untaggedSwiftPosClocks).toBe(2)
    expect(stripped.sales?.partial).toBe(true)

    const parsed = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      clockedIn: [],
      roster: [],
      totals: {},
      appliedLocations: [1, 2],
      untaggedSwiftPosClocks: 2,
      sales: {
        gross: 100,
        net: 87,
        receipts: 2,
        attributedGross: 100,
        truncated: false,
        partial: true,
        fetchedAt: '2026-12-15T09:55:00.000Z',
        splh: 50,
        rows: [],
      },
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status !== 'OK') return
    expect(parsed.view.appliedLocations).toEqual([1, 2])
    expect(parsed.view.untaggedSwiftPosClocks).toBe(2)
    expect(parsed.view.sales?.partial).toBe(true)
  })

  it('omits empty appliedLocations on parse and leaves old payloads unchanged', () => {
    const parsed = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      clockedIn: [],
      roster: [],
      totals: {},
      sales: null,
      appliedLocations: [],
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.appliedLocations).toBeUndefined()
      expect(parsed.view.untaggedSwiftPosClocks).toBeUndefined()
    }
  })
})

describe('hidden pay on the live staff view (#453)', () => {
  function keys(value: unknown, out: string[] = []): string[] {
    if (!value || typeof value !== 'object') return out
    if (Array.isArray(value)) {
      for (const item of value) keys(item, out)
      return out
    }
    for (const [key, child] of Object.entries(value)) {
      out.push(key)
      keys(child, out)
    }
    return out
  }

  const HIDDEN_JANE: LiveStaffPerson = { ...JANE, payHidden: true }
  const fullAccess: LiveStaffAccess = {
    clocks: true,
    roster: true,
    wages: true,
    pos: true,
    staff: true,
  }
  const view = base({
    staff: [HIDDEN_JANE, BOB],
    clocks: [
      {
        id: 'c1',
        staffId: 's1',
        positionId: 'p1',
        clockIn: '2026-12-15T08:00:00.000Z',
        clockOut: null,
        isActive: true,
        breaksMinutes: 0,
      },
    ],
    shifts: [{ id: 'sh1', staffId: 's1', positionId: 'p1', startTime: '08:00', endTime: '16:00' }],
    sales: {
      rows: [{ clerkId: 'CL1', label: 'Jane', gross: 100, net: 87, receipts: 2 }],
      totals: { gross: 100, net: 87, receipts: 2 },
    },
  })

  it('builds the real wages and totals before stripping', () => {
    expect(view.clockedIn[0]).toMatchObject({ hourlyRate: 25, estimatedCost: 50, payHidden: true })
    expect(view.roster[0]).toMatchObject({ hourlyRate: 25, plannedCost: 200, payHidden: true })
    expect(view.totals.actualCost).toBe(50)
    expect(view.totals.rosteredCost).toBe(200)
    expect(view.totals.labourPercent).toBe(50)
  })

  it('strips per-row wages of a hidden person without changing the real totals', () => {
    const stripped = stripLiveStaffView(view, fullAccess)
    const clock = stripped.clockedIn[0]
    expect(clock.payHidden).toBe(true)
    const clockKeys = keys(clock)
    expect(clockKeys).not.toContain('hourlyRate')
    expect(clockKeys).not.toContain('estimatedCost')
    const shift = stripped.roster[0]
    expect(shift.payHidden).toBe(true)
    const shiftKeys = keys(shift)
    expect(shiftKeys).not.toContain('hourlyRate')
    expect(shiftKeys).not.toContain('plannedCost')
    // Aggregate totals still include the hidden person's real rate.
    expect(stripped.totals).toMatchObject({
      rosteredCost: 200,
      actualCost: 50,
      varianceCost: -150,
      labourPercent: 50,
    })
  })

  it('keeps the hidden person\'s row wages for ADMIN or a hidden-pay grant holder', () => {
    const stripped = stripLiveStaffView(view, fullAccess, { canViewHiddenPay: true })
    expect(stripped.clockedIn[0].hourlyRate).toBe(25)
    expect(stripped.clockedIn[0].estimatedCost).toBe(50)
    expect(stripped.roster[0].hourlyRate).toBe(25)
    expect(stripped.roster[0].plannedCost).toBe(200)
  })

  it('hides per-row wages on a completed session while keeping clock-out fields and totals', () => {
    const completedView = base({
      staff: [HIDDEN_JANE, BOB],
      clocks: [
        {
          id: 'c1',
          staffId: 's1',
          positionId: 'p1',
          clockIn: '2026-12-15T08:00:00.000Z',
          clockOut: '2026-12-15T12:00:00.000Z',
          isActive: false,
          breaksMinutes: 0,
        },
      ],
    })
    const stripped = stripLiveStaffView(completedView, fullAccess)
    const row = stripped.clockedIn[0]
    expect(row).toMatchObject({
      status: 'COMPLETED',
      clockOutAt: '2026-12-15T12:00:00.000Z',
      clockOutLocal: '12:00',
      payHidden: true,
      flags: ['OUTSIDE_ROSTER'],
    })
    expect(row.hourlyRate).toBeUndefined()
    expect(row.estimatedCost).toBeUndefined()
    expect(stripped.totals.actualCost).toBe(100)

    const visible = stripLiveStaffView(completedView, fullAccess, { canViewHiddenPay: true })
    expect(visible.clockedIn[0].estimatedCost).toBe(100)
  })

  it('preserves the payHidden marker through parseLiveStaffResponse', () => {
    const parsed = parseLiveStaffResponse(200, {
      venueId: 'v1',
      venueName: 'TEST VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      generatedAt: '2026-12-15T10:00:00.000Z',
      posStatus: 'OK',
      access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          elapsedHours: 2,
          paidHours: 2,
          payHidden: true,
          flags: [],
        },
      ],
      roster: [],
      totals: { actualHours: 2, actualCost: 50 },
      sales: null,
    })
    expect(parsed.status).toBe('OK')
    if (parsed.status === 'OK') {
      expect(parsed.view.clockedIn[0].payHidden).toBe(true)
      expect(parsed.view.clockedIn[0].estimatedCost).toBeUndefined()
    }
  })
})

const ALL_ACCESS: LiveStaffAccess = { clocks: true, roster: true, wages: true, pos: true, staff: true }

function compactView(overrides: Partial<LiveStaffCompactView> = {}): LiveStaffCompactView {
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
    complete: true,
    partial: false,
    truncated: false,
    ...overrides,
  }
}

function allVenuesView(overrides: Partial<LiveStaffView> = {}): LiveStaffView {
  return {
    venueId: 'v1',
    venueName: 'VENUE ONE',
    date: '2026-12-15',
    timezone: 'UTC',
    generatedAt: '2026-12-15T10:00:00.000Z',
    fetchedAt: '2026-12-15T09:55:00.000Z',
    posStatus: 'OK',
    access: { ...ALL_ACCESS },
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
      {
        id: 'c2',
        staffId: 's2',
        name: 'BOB SMITH',
        role: null,
        clockInAt: '2026-12-15T09:00:00.000Z',
        clockInLocal: '09:00',
        elapsedHours: 1,
        paidHours: 1,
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
    totals: {
      rosteredHours: 7.5,
      rosteredCost: 187.5,
      actualHours: 2.5,
      actualCost: 57.5,
      varianceHours: -5,
      varianceCost: -130,
      labourPercent: 11.5,
    },
    sales: {
      gross: 500,
      net: 434.78,
      receipts: 12,
      attributedGross: 400,
      truncated: false,
      fetchedAt: '2026-12-15T09:55:00.000Z',
      splh: 160,
      rows: [],
    },
    unlinkedClerks: 1,
    ...overrides,
  }
}

describe('compactLiveStaffView (#494)', () => {
  it('counts only ACTIVE sessions in clockedInCount (#627)', () => {
    const view = allVenuesView({
      clockedIn: [
        {
          id: 'c1',
          staffId: 's1',
          name: 'JANE DOE',
          role: 'BARISTA',
          clockInAt: '2026-12-15T08:00:00.000Z',
          clockInLocal: '08:00',
          status: 'ACTIVE',
          elapsedHours: 2,
          paidHours: 1.5,
          source: 'HOSPO',
          flags: [],
        },
        {
          id: 'c2',
          staffId: 's2',
          name: 'BOB SMITH',
          role: null,
          clockInAt: '2026-12-15T06:00:00.000Z',
          clockInLocal: '06:00',
          status: 'COMPLETED',
          clockOutAt: '2026-12-15T07:00:00.000Z',
          clockOutLocal: '07:00',
          elapsedHours: 1,
          paidHours: 1,
          source: 'HOSPO',
          flags: [],
        },
      ],
    })
    expect(compactLiveStaffView(view).clockedInCount).toBe(1)
  })

  it('projects counts, totals, sales gross, unlinked clerks and completeness', () => {
    const compact = compactLiveStaffView({ ...allVenuesView(), sharedFrom: 'SOURCE VENUE' })
    expect(compact).toMatchObject({
      venueId: 'v1',
      venueName: 'VENUE ONE',
      sharedFrom: 'SOURCE VENUE',
      date: '2026-12-15',
      timezone: 'UTC',
      fetchedAt: '2026-12-15T09:55:00.000Z',
      posStatus: 'OK',
      access: ALL_ACCESS,
      clockedInCount: 2,
      rosterCount: 1,
      salesGross: 500,
      unlinkedClerks: 1,
      complete: true,
      partial: false,
      truncated: false,
    })
    expect(compact.totals).toEqual({
      rosteredHours: 7.5,
      rosteredCost: 187.5,
      actualHours: 2.5,
      actualCost: 57.5,
      varianceHours: -5,
      varianceCost: -130,
      labourPercent: 11.5,
    })
  })

  it('marks pos failures/partial/truncated and ignores POS when the viewer lacks the grant', () => {
    const failed = compactLiveStaffView(
      allVenuesView({ posStatus: 'UNAVAILABLE', posMessage: 'COULD NOT REACH SWIFTDOSNET', sales: null }),
    )
    expect(failed).toMatchObject({
      complete: false,
      partial: true,
      truncated: false,
      posMessage: 'COULD NOT REACH SWIFTDOSNET',
    })
    expect('salesGross' in failed).toBe(false)

    const truncated = compactLiveStaffView(
      allVenuesView({
        sales: { ...allVenuesView().sales!, truncated: true, partial: true },
      }),
    )
    expect(truncated).toMatchObject({ complete: false, partial: true, truncated: true })

    const noPos = compactLiveStaffView(
      allVenuesView({
        posStatus: 'NO_ACCESS',
        access: { ...ALL_ACCESS, pos: false },
        sales: null,
      }),
    )
    expect(noPos).toMatchObject({ complete: true, partial: false, truncated: false })
  })
})

describe('summariseLiveStaffCompactTotals (#494)', () => {
  it('sums counts, hours, costs, variance, sales and labour % when every venue grants access', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView(),
      compactView({
        venueId: 'v2',
        venueName: 'VENUE TWO',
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
      }),
    ])
    expect(totals).toEqual({
      clockedInCount: 3,
      rosteredHours: 23.5,
      rosteredCost: 527.5,
      actualHours: 6,
      actualCost: 150,
      varianceHours: -17.5,
      varianceCost: -377.5,
      salesGross: 750,
      labourPercent: 20,
    })
  })

  it('omits every wage field when one contributing venue lacks team.payroll.view', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView(),
      compactView({
        venueId: 'v2',
        access: { ...ALL_ACCESS, wages: false },
        totals: { rosteredHours: 8, actualHours: 2, varianceHours: -6 },
        salesGross: undefined,
      }),
    ])
    expect(totals.clockedInCount).toBe(4)
    expect(totals.rosteredHours).toBe(23.5)
    expect(totals.actualHours).toBe(6)
    expect(totals.varianceHours).toBe(-17.5)
    for (const key of ['rosteredCost', 'actualCost', 'varianceCost', 'labourPercent']) {
      expect(key in totals).toBe(false)
    }
  })

  it('omits labour % when any venue is missing the sales side and keeps hours only where granted', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView(),
      compactView({
        venueId: 'v2',
        access: { ...ALL_ACCESS, pos: false },
        posStatus: 'NO_ACCESS',
        salesGross: undefined,
        totals: {
          rosteredHours: 8,
          rosteredCost: 180,
          actualHours: 2,
          actualCost: 50,
          varianceHours: -6,
          varianceCost: -130,
        },
      }),
    ])
    expect(totals.actualHours).toBe(6)
    expect('labourPercent' in totals).toBe(false)
    expect('salesGross' in totals).toBe(false)
  })

  it('omits clock/roster fields when any venue lacks those grants and handles zero contributing venues', () => {
    const noRoster = summariseLiveStaffCompactTotals([
      compactView(),
      compactView({
        venueId: 'v2',
        access: { ...ALL_ACCESS, roster: false, clocks: false },
        totals: { rosteredCost: 10, actualCost: 5 },
      }),
    ])
    expect('rosteredHours' in noRoster).toBe(false)
    expect('actualHours' in noRoster).toBe(false)
    expect('varianceHours' in noRoster).toBe(false)
    expect(noRoster.clockedInCount).toBe(4)

    expect(summariseLiveStaffCompactTotals([])).toEqual({ clockedInCount: 0 })
  })

  it('reports null labour % when every contributing venue has both sides but combined sales are zero', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView({ salesGross: 0 }),
      compactView({ venueId: 'v2', salesGross: 0 }),
    ])
    expect(totals.salesGross).toBe(0)
    expect(totals.labourPercent).toBeNull()
  })

  it('adds combined unconfirmed sales and predicted labour % only when every venue has usable pending (#629)', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView({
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
      compactView({
        venueId: 'v2',
        venueName: 'VENUE TWO',
        clockedInCount: 1,
        rosterCount: 2,
        totals: {
          rosteredHours: 8,
          rosteredCost: 180,
          actualHours: 2,
          actualCost: 50,
          varianceHours: -6,
          varianceCost: -130,
          labourPercent: 20,
          labourPercentIncludingUnconfirmed: 16.67,
          unconfirmedSalesGross: 50,
        },
        salesGross: 250,
      }),
    ])
    expect(totals).toEqual({
      clockedInCount: 3,
      rosteredHours: 23.5,
      rosteredCost: 527.5,
      actualHours: 6,
      actualCost: 150,
      varianceHours: -17.5,
      varianceCost: -377.5,
      salesGross: 750,
      labourPercent: 20,
      // 150 / (750 + 300) × 100
      labourPercentIncludingUnconfirmed: 14.29,
      unconfirmedSalesGross: 300,
    })
  })

  it('omits the ALL VENUES predicted % when one contributing venue lacks usable pending', () => {
    const totals = summariseLiveStaffCompactTotals([
      compactView({
        totals: {
          ...compactView().totals,
          labourPercentIncludingUnconfirmed: 13.33,
          unconfirmedSalesGross: 250,
        },
      }),
      compactView({
        venueId: 'v2',
        totals: {
          rosteredHours: 8,
          rosteredCost: 180,
          actualHours: 2,
          actualCost: 50,
          varianceHours: -6,
          varianceCost: -130,
          labourPercent: 20,
        },
        salesGross: 250,
      }),
    ])
    expect(totals.labourPercent).toBe(20)
    expect('labourPercentIncludingUnconfirmed' in totals).toBe(false)
    expect('unconfirmedSalesGross' in totals).toBe(false)
  })

  it('reports null ALL VENUES predicted labour % when combined confirmed + pending sales are zero', () => {
    const zeroTotals = {
      ...compactView().totals,
      actualCost: 50,
      labourPercent: null,
      labourPercentIncludingUnconfirmed: null,
      unconfirmedSalesGross: 0,
    }
    const totals = summariseLiveStaffCompactTotals([
      compactView({ totals: zeroTotals, salesGross: 0 }),
      compactView({ venueId: 'v2', totals: zeroTotals, salesGross: 0 }),
    ])
    expect(totals.unconfirmedSalesGross).toBe(0)
    expect('labourPercentIncludingUnconfirmed' in totals).toBe(true)
    expect(totals.labourPercentIncludingUnconfirmed).toBeNull()
  })
})

describe('parseLiveStaffResponse ALL VENUES (#494)', () => {
  const compactRow = (venueId: string, overrides: Record<string, unknown> = {}) => ({
    state: 'OK',
    venueId,
    venueName: `VENUE ${venueId}`,
    sharedFrom: null,
    date: '2026-12-15',
    timezone: 'UTC',
    fetchedAt: '2026-12-15T09:55:00.000Z',
    posStatus: 'OK',
    access: { clocks: true, roster: true, wages: true, pos: true, staff: true },
    clockedInCount: 2,
    rosterCount: 1,
    totals: { actualHours: 2.5, actualCost: 57.5, labourPercent: 11.5 },
    salesGross: 500,
    unlinkedClerks: 1,
    complete: true,
    partial: false,
    truncated: false,
    ...overrides,
  })

  it('parses compact OK rows, error rows, totals and freshness fields', () => {
    const parsed = parseLiveStaffResponse(200, {
      state: 'ALL_VENUES',
      generatedAt: '2026-12-15T10:00:00.000Z',
      refreshMinutes: 4,
      appliedLocations: ['2', 1],
      venues: [
        compactRow('A'),
        compactRow('B', {
          sharedFrom: 'SOURCE VENUE',
          posStatus: 'AUTH_FAILED',
          posMessage: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
          complete: false,
          partial: true,
          salesGross: null,
        }),
        {
          state: 'NO_ACCESS',
          venueId: 'C',
          venueName: 'VENUE C',
          sharedFrom: null,
          error: 'NO ACCESS',
        },
      ],
      totals: {
        clockedInCount: 4,
        actualHours: 5,
        actualCost: 115,
        labourPercent: 11.5,
      },
      partial: true,
      complete: false,
      truncated: false,
    })
    expect(parsed.status).toBe('ALL_VENUES')
    if (parsed.status !== 'ALL_VENUES') return
    expect(parsed.view.generatedAt).toBe('2026-12-15T10:00:00.000Z')
    expect(parsed.view.refreshMinutes).toBe(4)
    expect(parsed.view.appliedLocations).toEqual([1, 2])
    expect(parsed.view.partial).toBe(true)
    expect(parsed.view.complete).toBe(false)
    expect(parsed.view.truncated).toBe(false)
    expect(parsed.view.totals).toEqual({
      clockedInCount: 4,
      actualHours: 5,
      actualCost: 115,
      labourPercent: 11.5,
    })
    expect(parsed.view.venues).toHaveLength(3)
    const [a, b, c] = parsed.view.venues
    expect(a).toMatchObject({ state: 'OK', sharedFrom: null })
    if (a.state === 'OK') {
      expect(a.view.venueId).toBe('A')
      expect(a.view.venueName).toBe('VENUE A')
      expect(a.view.clockedInCount).toBe(2)
      expect(a.view.rosterCount).toBe(1)
      expect(a.view.salesGross).toBe(500)
      expect(a.view.complete).toBe(true)
      expect(a.view.access).toEqual({ clocks: true, roster: true, wages: true, pos: true, staff: true })
      expect(a.view.totals).toEqual({ actualHours: 2.5, actualCost: 57.5, labourPercent: 11.5 })
    }
    expect(b).toMatchObject({ state: 'OK', sharedFrom: 'SOURCE VENUE' })
    if (b.state === 'OK') {
      expect(b.view.posStatus).toBe('AUTH_FAILED')
      expect(b.view.posMessage).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
      expect(b.view.partial).toBe(true)
      expect(b.view.complete).toBe(false)
    }
    expect(c).toEqual({
      state: 'NO_ACCESS',
      venueId: 'C',
      venueName: 'VENUE C',
      sharedFrom: null,
      error: 'NO ACCESS',
    })
    const metrics = liveStaffAllVenuesMetrics(parsed.view.venues)
    expect(aggregateStatus(metrics)).toBe('PARTIAL')
    expect(allVenuesTotalNote(metrics)).toBe('PARTIAL TOTAL — 2 VENUES UNAVAILABLE')
  })

  it('parses additive unconfirmed labour % fields on compact rows and ALL VENUES totals (#629)', () => {
    const parsed = parseLiveStaffResponse(200, {
      state: 'ALL_VENUES',
      venues: [
        compactRow('A', {
          totals: {
            actualHours: 2.5,
            actualCost: 57.5,
            labourPercent: 11.5,
            labourPercentIncludingUnconfirmed: 9.58,
            unconfirmedSalesGross: 100,
          },
        }),
      ],
      totals: {
        clockedInCount: 2,
        actualHours: 2.5,
        actualCost: 57.5,
        labourPercent: 11.5,
        labourPercentIncludingUnconfirmed: 9.58,
        unconfirmedSalesGross: 100,
      },
    })
    expect(parsed.status).toBe('ALL_VENUES')
    if (parsed.status !== 'ALL_VENUES') return
    expect(parsed.view.totals).toEqual({
      clockedInCount: 2,
      actualHours: 2.5,
      actualCost: 57.5,
      labourPercent: 11.5,
      labourPercentIncludingUnconfirmed: 9.58,
      unconfirmedSalesGross: 100,
    })
    const [a] = parsed.view.venues
    expect(a.state).toBe('OK')
    if (a.state === 'OK') {
      expect(a.view.totals).toEqual({
        actualHours: 2.5,
        actualCost: 57.5,
        labourPercent: 11.5,
        labourPercentIncludingUnconfirmed: 9.58,
        unconfirmedSalesGross: 100,
      })
    }
  })

  it('derives totals from non-shared OK rows and omits absent wage keys', () => {
    const parsed = parseLiveStaffResponse(200, {
      state: 'ALL_VENUES',
      venues: [
        compactRow('A', { totals: { actualHours: 2 }, salesGross: undefined }),
        compactRow('B', { sharedFrom: 'SOURCE VENUE', totals: { actualHours: 2 }, salesGross: undefined }),
      ],
    })
    expect(parsed.status).toBe('ALL_VENUES')
    if (parsed.status !== 'ALL_VENUES') return
    expect(parsed.view.totals).toEqual({
      clockedInCount: 2,
      rosteredHours: 0,
      actualHours: 2,
      varianceHours: 0,
    })
    expect(parsed.view.refreshMinutes).toBe(5)
    expect(parsed.view.complete).toBe(true)
    expect(parsed.view.partial).toBe(false)
    expect(parsed.view.appliedLocations).toBeUndefined()
  })

  it('rejects a missing venues list and keeps legacy NEEDS_VENUE parsing', () => {
    expect(parseLiveStaffResponse(200, { state: 'ALL_VENUES' })).toEqual({
      status: 'ERROR',
      message: 'LIVE STAFF RESPONSE WAS INCOMPLETE',
    })
    expect(
      parseLiveStaffResponse(200, {
        needsVenue: true,
        code: 'VENUE_REQUIRED',
        error: 'SELECT A VENUE IN THE LEFT PANEL',
      }),
    ).toEqual({ status: 'NEEDS_VENUE', message: 'SELECT A VENUE IN THE LEFT PANEL' })
  })
})
