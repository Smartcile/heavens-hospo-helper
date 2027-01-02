import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canViewHiddenPay } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    shift: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    budgetDay: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canViewHiddenPay: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/pay-visibility.server', () => ({ canViewHiddenPay }))

import { GET } from './route'

function req(query = '', cookie?: string): NextRequest {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/roster${query}`, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canViewHiddenPay.mockResolvedValue(false)
  prisma.staff.findMany.mockResolvedValue([
    {
      id: 's1',
      firstName: 'AMY',
      lastName: 'SMITH',
      hourlyRate: 25,
      employmentType: 'FULL_TIME',
      minHoursPerWeek: 20,
      wantedHoursPerWeek: null,
      targetHoursPerWeek: 30,
      department: { name: 'BAR' },
      positions: [
        { positionId: 'p1', hourlyRate: null, position: { id: 'p1', name: 'BARISTA', colour: '#fff', hourlyRate: 28 } },
      ],
    },
  ])
  prisma.shift.findMany.mockResolvedValue([
    {
      id: 'sh1',
      staffId: 's1',
      date: new Date('2026-11-02T00:00:00Z'),
      startTime: '09:00',
      endTime: '17:00',
      breakMinutes: 30,
      colour: null,
      tag: null,
      note: null,
      status: 'DRAFT',
      positionId: 'p1',
      calendarEventId: null,
      position: { name: 'BARISTA', colour: '#fff' },
    },
  ])
  prisma.venueClosedDay.findMany.mockResolvedValue([])
  prisma.staffAvailability.findMany.mockResolvedValue([
    {
      id: 'a1',
      staffId: 's1',
      date: new Date('2026-11-02T00:00:00Z'),
      timeOff: true,
      status: 'APPROVED',
      type: 'UNAVAILABLE',
      isAllDay: true,
      startTime: null,
      endTime: null,
      segments: [],
      notes: null,
    },
  ])
  prisma.budgetDay.findMany.mockResolvedValue([
    {
      date: new Date('2026-11-02T00:00:00Z'),
      allocations: [
        { amount: 1000, category: { name: 'REVENUE' } },
        { amount: 300, category: { name: 'BEVERAGE' } },
      ],
    },
  ])
})

describe('GET /api/admin/roster (shared week reader regression)', () => {
  it('returns the same grid shape and summary after the extraction', async () => {
    const res = await GET(req('?start=2026-11-02&end=2026-11-02'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.shifts).toHaveLength(1)
    expect(body.shifts[0]).toMatchObject({
      id: 'sh1',
      date: '2026-11-02',
      positionName: 'BARISTA',
      status: 'DRAFT',
    })
    expect(body.budgetedSalesByDate).toEqual({ '2026-11-02': 1000 })
    // 8h - 0.5h break = 7.5 paid hours at the role rate (28).
    expect(body.summary.totalPaidHours).toBe(7.5)
    expect(body.summary.totalCost).toBe(210)
    expect(body.summary.budgetedSales).toBe(1000)
    expect(body.summary.staffingRatio).toBe(21)
    expect(body.blockedDays).toEqual({ s1: ['2026-11-02'] })
    expect(body.staff[0].positions[0].rate).toBe(28)
  })

  it('follows the custom staff order (sortOrder nulls last, then first name) (#452)', async () => {
    const res = await GET(req('?start=2026-11-02&end=2026-11-02'))
    expect(res.status).toBe(200)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [
          { sortOrder: { sort: 'asc', nulls: 'last' } },
          { firstName: 'asc' },
          { lastName: 'asc' },
        ],
      }),
    )
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
  })
})

describe('GET /api/admin/roster venue scoping (#326/B3)', () => {
  it('refuses a single-venue manager reading another venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await GET(req('?venueId=v2&start=2026-12-14&end=2026-12-20', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('reads the manager active shared venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req('?venueId=v2&start=2026-12-14&end=2026-12-20', 'admin-active-venue=v2'))
    expect(res.status).toBe(200)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2', workProfile: 'OPERATIONAL' }) }),
    )
  })

  it('lets an admin read an accessible venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req('?venueId=v2&start=2026-12-14&end=2026-12-20'))
    expect(res.status).toBe(200)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req('?venueId=v9'))
    expect(res.status).toBe(403)
  })
})

describe('hidden pay on the roster week (#453)', () => {
  const staffRow = {
    id: 's1',
    firstName: 'AMY',
    lastName: 'SMITH',
    hourlyRate: 25,
    payHidden: true,
    employmentType: 'FULL_TIME',
    minHoursPerWeek: 20,
    wantedHoursPerWeek: null,
    targetHoursPerWeek: 30,
    department: { name: 'BAR' },
    positions: [
      { positionId: 'p1', hourlyRate: null, position: { id: 'p1', name: 'BARISTA', colour: '#fff', hourlyRate: 28 } },
    ],
  }

  it('strips rates and the person\'s cost for an unauthorised viewer but keeps real totals', async () => {
    canViewHiddenPay.mockResolvedValue(false)
    prisma.staff.findMany.mockResolvedValue([staffRow])
    const res = await GET(req('?start=2026-11-02&end=2026-11-02'))
    const body = await res.json()
    expect(res.status).toBe(200)
    // Per-person pay is withheld.
    expect(body.staff[0]).toMatchObject({ payHidden: true, payVisible: false, hourlyRate: null })
    expect(body.staff[0].positions[0].rate).toBeNull()
    expect(body.staffTotals.s1).toMatchObject({ hours: 7.5, cost: null, shiftCount: 1 })
    // Aggregate totals still include the real rate ($28 × 7.5h = $210).
    expect(body.summary.totalCost).toBe(210)
    expect(body.positionTotals[0]).toMatchObject({ name: 'BARISTA', hours: 7.5, cost: 210 })
  })

  it('returns the hidden person\'s rates and cost to ADMIN or a grant holder', async () => {
    canViewHiddenPay.mockResolvedValue(true)
    prisma.staff.findMany.mockResolvedValue([staffRow])
    const res = await GET(req('?start=2026-11-02&end=2026-11-02'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.staff[0]).toMatchObject({ payHidden: true, payVisible: true, hourlyRate: 25 })
    expect(body.staff[0].positions[0].rate).toBe(28)
    expect(body.staffTotals.s1).toMatchObject({ hours: 7.5, cost: 210, shiftCount: 1 })
  })
})

describe('GET /api/admin/roster — venue closed days (#706)', () => {
  it('returns only roster-affected closures; an operational day shows nothing extra', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([
      {
        id: 'c1',
        venueId: 'v1',
        date: new Date('2026-11-03T00:00:00.000Z'),
        label: 'PUBLIC HOLIDAY',
        affectsTasks: true,
        affectsCalendar: true,
        affectsRoster: true,
        affectsBudget: true,
      },
      {
        id: 'c2',
        venueId: 'v1',
        date: new Date('2026-11-04T00:00:00.000Z'),
        label: 'CLEANING DAY',
        affectsTasks: true,
        affectsCalendar: true,
        affectsRoster: false,
        affectsBudget: true,
      },
    ])
    const res = await GET(req('?start=2026-11-02&end=2026-11-08'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.closedDays).toEqual([
      {
        id: 'c1',
        venueId: 'v1',
        date: '2026-11-03',
        label: 'PUBLIC HOLIDAY',
        areas: { tasks: true, calendar: true, roster: true, budget: true },
      },
    ])
  })
})
