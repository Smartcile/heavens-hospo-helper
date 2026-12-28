import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    calendarFeed: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
    area: { findFirst: vi.fn(), findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    floorPlan: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    $transaction: vi.fn(),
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

import { GET, POST } from '@/app/api/admin/calendar-feeds/route'

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/calendar-feeds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.calendarFeed.findFirst.mockResolvedValue(null)
  prisma.area.findFirst.mockResolvedValue({ id: 'a1', venueId: 'v1' })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'VENUE' }])
  prisma.calendarFeed.create.mockImplementation(async ({ data }: { data: unknown }) => data)
  prisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops))
})

describe('GET /api/admin/calendar-feeds', () => {
  it('counts only live events per room and exposes the dismissed flag', async () => {
    prisma.calendarFeed.findMany.mockResolvedValue([
      {
        id: 'f1',
        areaId: 'a1',
        name: 'ROOM CALENDAR',
        url: 'https://example.com/a.ics',
        source: 'ICAL',
        colour: null,
        floorPlanId: null,
        sortOrder: 0,
        isActive: true,
        lastSyncedAt: null,
        notes: null,
        roomDismissed: false,
        floorPlan: null,
      },
    ])
    prisma.floorPlan.findMany.mockResolvedValue([])
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'FUNCTION ROOM',
        colour: null,
        capacity: 22,
        floorPlanId: null,
        sortOrder: 0,
        notes: null,
        isActive: true,
        venueLinks: [],
        components: [],
        partOfCombinations: [],
        _count: { events: 0 },
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/calendar-feeds?venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.areas[0]).toMatchObject({ id: 'a1', eventCount: 0, isActive: true })
    expect(body.feeds[0]).toMatchObject({ id: 'f1', roomDismissed: false })
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          isActive: true,
          venue: { select: { id: true, name: true } },
          _count: { select: { events: { where: { deletedAt: null } } } },
        }),
      }),
    )
  })

  it('trims the room list to the contract for a receiving venue (#353)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.calendarFeed.findMany.mockResolvedValue([
      {
        id: 'f1',
        areaId: 'a1',
        name: 'OWNER CALENDAR',
        url: 'https://example.com/a.ics',
        source: 'ICAL',
        colour: null,
        floorPlanId: null,
        sortOrder: 0,
        isActive: true,
        lastSyncedAt: null,
        notes: 'OWNER FEED NOTE',
        roomDismissed: false,
        floorPlan: null,
      },
    ])
    prisma.floorPlan.findMany.mockResolvedValue([])
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'FUNCTION ROOM',
        colour: null,
        capacity: 22,
        floorPlanId: null,
        sortOrder: 0,
        notes: 'OWNER ONLY NOTE',
        isActive: true,
        venue: { id: 'v1', name: 'OWNER VENUE' },
        venueLinks: [
          { venueId: 'v1', isOwner: true, venue: { id: 'v1', name: 'OWNER VENUE' } },
          { venueId: 'v2', isOwner: false, venue: { id: 'v2', name: 'THIS VENUE' } },
          { venueId: 'v3', isOwner: false, venue: { id: 'v3', name: 'THIRD VENUE' } },
        ],
        components: [],
        partOfCombinations: [],
        _count: { events: 3 },
      },
    ])

    const body = await (
      await GET(new NextRequest('http://localhost/api/admin/calendar-feeds?venueId=v2'))
    ).json()
    expect(body.areas[0]).toMatchObject({
      id: 'a1',
      isOwner: false,
      ownerVenueId: 'v1',
      ownerVenueName: 'OWNER VENUE',
      feedCount: 0,
    })
    for (const field of ['notes', 'venueLinks', 'sharedWith', 'eventCount', 'venue']) {
      expect(body.areas[0]).not.toHaveProperty(field)
    }
  })

  it('exposes component rooms and the combinations a room belongs to', async () => {
    prisma.calendarFeed.findMany.mockResolvedValue([])
    prisma.floorPlan.findMany.mockResolvedValue([])
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'RESTAURANT',
        colour: null,
        capacity: 120,
        floorPlanId: null,
        sortOrder: 0,
        notes: null,
        isActive: true,
        venueLinks: [],
        components: [
          { componentArea: { id: 'c1', name: 'MAIN DINING', colour: null, isActive: true } },
          { componentArea: { id: 'c2', name: 'BAR', colour: null, isActive: true } },
        ],
        partOfCombinations: [{ combinationArea: { id: 'x1', name: 'WHOLE VENUE' } }],
        _count: { events: 0 },
      },
    ])

    const body = await (
      await GET(new NextRequest('http://localhost/api/admin/calendar-feeds?venueId=v1'))
    ).json()
    expect(body.areas[0].components).toEqual([
      { id: 'c1', name: 'MAIN DINING', colour: null, isActive: true },
      { id: 'c2', name: 'BAR', colour: null, isActive: true },
    ])
    expect(body.areas[0].usedIn).toEqual([{ id: 'x1', name: 'WHOLE VENUE' }])
  })

  it('lists every live venue for the room share picker (#456)', async () => {
    prisma.calendarFeed.findMany.mockResolvedValue([])
    prisma.floorPlan.findMany.mockResolvedValue([])
    prisma.area.findMany.mockResolvedValue([])
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', name: 'VENUE ONE' },
      { id: 'v9', name: 'VENUE NINE' },
    ])

    const body = await (
      await GET(new NextRequest('http://localhost/api/admin/calendar-feeds?venueId=v1'))
    ).json()

    expect(prisma.venue.findMany).toHaveBeenCalledWith({
      where: { deletedAt: null, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    })
    expect(body.venues).toEqual([
      { id: 'v1', name: 'VENUE ONE' },
      { id: 'v9', name: 'VENUE NINE' },
    ])
  })
})

describe('POST /api/admin/calendar-feeds', () => {
  it('rejects a feed with no explicit room choice', async () => {
    const res = await POST(request({ venueId: 'v1', name: 'TE KAWAU ROOM', url: 'https://example.com/a.ics' }))
    expect(res.status).toBe(400)
    expect(prisma.calendarFeed.create).not.toHaveBeenCalled()
  })

  it('links a feed to the chosen room', async () => {
    const res = await POST(
      request({ venueId: 'v1', name: 'TE KAWAU ROOM', url: 'https://example.com/a.ics', areaId: 'a1' }),
    )
    expect(res.status).toBe(201)
    expect(prisma.calendarFeed.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1', roomDismissed: false }),
    })
  })

  it('accepts an explicit UNASSIGNED choice and marks the feed dismissed', async () => {
    const res = await POST(
      request({ venueId: 'v1', name: 'TE KAWAU ROOM', url: 'https://example.com/a.ics', areaId: null }),
    )
    expect(res.status).toBe(201)
    expect(prisma.calendarFeed.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: null, roomDismissed: true }),
    })
  })
})
