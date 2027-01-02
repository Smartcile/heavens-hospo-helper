import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, staffHasPermission, loadVenueClosedDays, saveVenueClosure } = vi.hoisted(() => ({
  prisma: { venueClosedDay: { findMany: vi.fn(), findFirst: vi.fn() } },
  getServerSession: vi.fn(),
  staffHasPermission: vi.fn(),
  loadVenueClosedDays: vi.fn(),
  saveVenueClosure: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ staffHasPermission }))
vi.mock('@/lib/closed-days.server', () => ({ loadVenueClosedDays, saveVenueClosure }))

import { GET, PUT } from './route'

const CLOSURE = {
  id: 'c1',
  venueId: 'v1',
  date: '2026-12-25',
  label: 'CHRISTMAS',
  areas: { tasks: true, calendar: true, roster: true, budget: true },
}

let allowed: Set<string>

function getReq(query: string) {
  return new NextRequest(`http://localhost/api/admin/closed-days${query}`)
}

function putReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/closed-days', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function adminSession(availableVenueIds: string[] = ['v1', 'v2']) {
  return { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds } }
}

beforeEach(() => {
  vi.clearAllMocks()
  allowed = new Set([
    'calendar.calendar.view',
    'team.roster.view',
    'performance.budget.view',
    'calendar.calendar.edit',
    'team.roster.edit',
    'performance.budget.edit',
  ])
  getServerSession.mockResolvedValue(adminSession())
  staffHasPermission.mockImplementation(async (_id: string, _venue: string, key: string) => allowed.has(key))
  loadVenueClosedDays.mockResolvedValue([CLOSURE])
  saveVenueClosure.mockResolvedValue(CLOSURE)
})

describe('GET /api/admin/closed-days', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('?venueId=v1&from=2026-12-01&to=2026-12-31'))).status).toBe(401)
  })

  it('returns closures for the scoped venue and range', async () => {
    const res = await GET(getReq('?venueId=v1&from=2026-12-01&to=2026-12-31'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ closedDays: [CLOSURE] })
    expect(loadVenueClosedDays).toHaveBeenCalledWith('v1', '2026-12-01', '2026-12-31')
  })

  it('allows any one of the calendar/roster/budget view grants', async () => {
    for (const key of ['calendar.calendar.view', 'team.roster.view', 'performance.budget.view']) {
      allowed = new Set([key])
      expect((await GET(getReq('?venueId=v1&from=2026-12-01&to=2026-12-31'))).status).toBe(200)
    }
    allowed = new Set()
    expect((await GET(getReq('?venueId=v1&from=2026-12-01&to=2026-12-31'))).status).toBe(403)
  })

  it('403s a venue the session cannot access', async () => {
    getServerSession.mockResolvedValue(adminSession(['v1', 'v2']))
    const res = await GET(getReq('?venueId=v3&from=2026-12-01&to=2026-12-31'))
    expect(res.status).toBe(403)
    expect(loadVenueClosedDays).not.toHaveBeenCalled()
  })

  it('400s missing or invalid dates and an inverted range', async () => {
    expect((await GET(getReq('?venueId=v1&from=2026-12-01'))).status).toBe(400)
    expect((await GET(getReq('?venueId=v1&from=bad&to=2026-12-31'))).status).toBe(400)
    expect((await GET(getReq('?venueId=v1&from=2026-02-30&to=2026-03-01'))).status).toBe(400)
    expect((await GET(getReq('?venueId=v1&from=2026-12-31&to=2026-12-01'))).status).toBe(400)
    expect(loadVenueClosedDays).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/closed-days', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({ date: '2026-12-25' }))).status).toBe(401)
  })

  it('creates/updates a closure with the scoped venue and actor', async () => {
    const res = await PUT(putReq({
      venueId: 'v2',
      date: '2026-12-25',
      label: ' christmas ',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
    }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ closedDay: CLOSURE })
    expect(saveVenueClosure).toHaveBeenCalledWith({
      venueId: 'v2',
      date: '2026-12-25',
      label: 'CHRISTMAS',
      areas: { tasks: true, calendar: true, roster: false, budget: true },
      closed: true,
      actorId: 'u1',
    })
  })

  it('allows any one of the calendar/roster/budget edit grants', async () => {
    for (const key of ['calendar.calendar.edit', 'team.roster.edit', 'performance.budget.edit']) {
      allowed = new Set([key])
      expect((await PUT(putReq({ venueId: 'v1', date: '2026-12-25' }))).status).toBe(200)
    }
    allowed = new Set(['calendar.calendar.view'])
    expect((await PUT(putReq({ venueId: 'v1', date: '2026-12-25' }))).status).toBe(403)
  })

  it('403s a single-venue session naming another venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await PUT(putReq({ venueId: 'v2', date: '2026-12-25' }))
    expect(res.status).toBe(403)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('400s invalid payloads', async () => {
    expect((await PUT(putReq({ venueId: 'v1', date: 'nope' }))).status).toBe(400)
    expect((await PUT(putReq({ venueId: 'v1', date: '2026-12-25', areas: { tasks: 'yes' } }))).status).toBe(400)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })
})
