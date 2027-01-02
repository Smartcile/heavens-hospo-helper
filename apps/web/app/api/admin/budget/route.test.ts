import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    budgetPeriod: { findFirst: vi.fn(), upsert: vi.fn() },
    budgetDay: { createMany: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    area: { findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET, POST } from './route'

const req = (url = 'http://localhost/api/admin/budget?year=2026&month=12') =>
  ({ url } as unknown as NextRequest)

const postReq = (body: unknown) =>
  ({ url: 'http://localhost/api/admin/budget', json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  prisma.budgetPeriod.findFirst.mockResolvedValue(null)
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.area.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
  prisma.venueClosedDay.findMany.mockResolvedValue([])
  prisma.budgetDay.createMany.mockResolvedValue({ count: 0 })
})

describe('GET /api/admin/budget — events summary (#295)', () => {
  it('returns an empty events summary alongside a missing period', async () => {
    const res = await GET(req())
    const body = await res.json()
    expect(body.period).toBeNull()
    expect(body.events).toEqual({ total: 0, monthByArea: [], byDay: {} })
  })

  it('scopes events to the venue (plus shared rooms) with a month-overlap query and deletedAt null', async () => {
    await GET(req())
    const where = prisma.calendarEvent.findMany.mock.calls[0][0].where
    expect(where.deletedAt).toBeNull()
    expect(where.startsAt.lt.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    expect(where.AND).toEqual([
      {
        OR: [
          { endsAt: null, startsAt: { gte: new Date(Date.UTC(2026, 11, 1)) } },
          { endsAt: { gte: new Date(Date.UTC(2026, 11, 1)) } },
        ],
      },
      {
        OR: [
          { venueId: 'v1' },
          {
            area: {
              deletedAt: null,
              OR: [{ venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } }],
            },
          },
        ],
      },
    ])
  })

  it('summarises events by day and area in the response', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        id: 'e1', title: 'CHRISTMAS LUNCH', areaId: 'a1', location: null, floorPlanSlug: null,
        startsAt: new Date(Date.UTC(2026, 11, 25, 12, 0)), endsAt: new Date(Date.UTC(2026, 11, 25, 15, 0)),
        allDay: false, pax: 60,
      },
    ])
    prisma.area.findMany.mockResolvedValue([{ id: 'a1', name: 'RESTAURANT', colour: '#FACC15', floorPlan: null }])

    const body = await (await GET(req())).json()
    expect(body.events.total).toBe(1)
    expect(body.events.monthByArea).toEqual([
      { areaId: 'a1', areaName: 'RESTAURANT', colour: '#FACC15', count: 1 },
    ])
    expect(body.events.byDay['2026-12-25'].events[0]).toMatchObject({
      title: 'CHRISTMAS LUNCH', startTime: '12:00', endTime: '15:00', pax: 60,
    })
  })

  it('includes the events summary on a found period too', async () => {
    prisma.budgetPeriod.findFirst.mockResolvedValue({
      id: 'p1', venueId: 'v1', year: 2026, month: 12, totalBudget: 50000,
      dailyWeights: null, categories: [], days: [],
    })
    const body = await (await GET(req())).json()
    expect(body.period.id).toBe('p1')
    expect(body.events).toBeTruthy()
  })

  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
  })
})

describe('GET /api/admin/budget — shared closed days (#706)', () => {
  it('returns the month closures alongside the period and events', async () => {
    prisma.budgetPeriod.findFirst.mockResolvedValue({
      id: 'p1', venueId: 'v1', year: 2026, month: 12, totalBudget: 50000,
      dailyWeights: null, categories: [], days: [],
    })
    prisma.venueClosedDay.findMany.mockResolvedValue([
      {
        id: 'c1', venueId: 'v1', date: new Date('2026-12-25T00:00:00.000Z'), label: 'CHRISTMAS',
        affectsTasks: true, affectsCalendar: true, affectsRoster: false, affectsBudget: true,
      },
    ])
    const body = await (await GET(req())).json()
    expect(body.closedDays).toEqual([
      {
        id: 'c1', venueId: 'v1', date: '2026-12-25', label: 'CHRISTMAS',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      },
    ])
    const where = prisma.venueClosedDay.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      date: {
        gte: new Date('2026-12-01T00:00:00.000Z'),
        lte: new Date('2026-12-31T00:00:00.000Z'),
      },
    })
  })

  it('includes an empty closedDays list on a month with no period', async () => {
    const body = await (await GET(req())).json()
    expect(body.closedDays).toEqual([])
  })
})

describe('POST /api/admin/budget — seed days from closures (#706)', () => {
  it('creates closed budget days as isWorkingDay false', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    prisma.budgetPeriod.upsert.mockResolvedValue({ id: 'p1', venueId: 'v1', year: 2026, month: 12 })
    prisma.venueClosedDay.findMany.mockResolvedValue([
      { date: new Date('2026-12-25T00:00:00.000Z') },
    ])
    prisma.budgetPeriod.findFirst.mockResolvedValue({
      id: 'p1', venueId: 'v1', year: 2026, month: 12, totalBudget: 1000,
      dailyWeights: null, categories: [], days: [],
    })

    const res = await POST(postReq({ venueId: 'v1', year: 2026, month: 12, totalBudget: 1000 }))
    expect(res.status).toBe(201)
    const rows = prisma.budgetDay.createMany.mock.calls[0][0].data as { date: Date; isWorkingDay: boolean }[]
    expect(rows.find((r) => r.date.toISOString().slice(0, 10) === '2026-12-25')?.isWorkingDay).toBe(false)
    expect(rows.find((r) => r.date.toISOString().slice(0, 10) === '2026-12-24')?.isWorkingDay).toBe(true)
  })
})
