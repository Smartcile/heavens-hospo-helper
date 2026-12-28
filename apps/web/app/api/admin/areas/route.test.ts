import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    area: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    areaVenue: { findMany: vi.fn(), create: vi.fn() },
    areaCombinationItem: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
      count: vi.fn(),
    },
    floorPlan: { findMany: vi.fn(), findFirst: vi.fn() },
    calendarFeed: { findMany: vi.fn(), create: vi.fn() },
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

import { GET, POST } from '@/app/api/admin/areas/route'

const session = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const adminSession = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue(session)
  prisma.area.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.floorPlan.findMany.mockResolvedValue([])
  prisma.calendarFeed.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'VENUE' }])
  prisma.areaCombinationItem.findMany.mockResolvedValue([])
  prisma.areaCombinationItem.updateMany.mockResolvedValue({ count: 0 })
  prisma.areaCombinationItem.upsert.mockResolvedValue({})
  prisma.areaCombinationItem.count.mockResolvedValue(0)
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('GET /api/admin/areas', () => {
  it('reads the owner rooms plus rooms shared into the active venue', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/areas?venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          OR: [
            { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
          ],
        },
      }),
    )
  })

  it('exposes owner/shared metadata for the room list', async () => {
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'RESTAURANT',
        colour: null,
        capacity: 10,
        floorPlanId: null,
        sortOrder: 0,
        notes: 'OWNER ONLY NOTE',
        ivvySpaceId: 42,
        isActive: true,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        deletedAt: null,
        floorPlan: null,
        venue: { id: 'v1', name: 'VENUE' },
        venueLinks: [
          { venueId: 'v1', isOwner: true, venue: { id: 'v1', name: 'VENUE' } },
          { venueId: 'v2', isOwner: false, venue: { id: 'v2', name: 'OTHER' } },
        ],
        components: [
          { componentArea: { id: 'c1', name: 'MAIN DINING', colour: '#111', isActive: true } },
          { componentArea: { id: 'c2', name: 'BAR', colour: null, isActive: true } },
        ],
        partOfCombinations: [{ combinationArea: { id: 'p1', name: 'WHOLE VENUE' } }],
        feeds: [
          {
            id: 'f1',
            name: 'OWNER CALENDAR',
            url: 'https://example.test/owner.ics',
            source: 'ICAL',
            isActive: true,
            lastSyncedAt: null,
          },
        ],
      },
    ])
    const res = await GET(new NextRequest('http://localhost/api/admin/areas?venueId=v1'))
    const body = await res.json()
    expect(body.areas[0]).toMatchObject({
      id: 'a1',
      isOwner: true,
      ownerVenueName: 'VENUE',
      notes: 'OWNER ONLY NOTE',
      ivvySpaceId: 42,
    })
    expect(body.areas[0].sharedWith).toEqual([{ venueId: 'v2', name: 'OTHER' }])
    expect(body.areas[0].feeds).toEqual([
      {
        id: 'f1',
        name: 'OWNER CALENDAR',
        url: 'https://example.test/owner.ics',
        source: 'ICAL',
        isActive: true,
        lastSyncedAt: null,
      },
    ])
    expect(body.areas[0].components).toEqual([
      { id: 'c1', name: 'MAIN DINING', colour: '#111', isActive: true },
      { id: 'c2', name: 'BAR', colour: null, isActive: true },
    ])
    expect(body.areas[0].usedIn).toEqual([{ id: 'p1', name: 'WHOLE VENUE' }])
    // The raw sharing relation and soft-delete stamps never reach the client.
    for (const field of ['venueLinks', 'createdAt', 'updatedAt', 'deletedAt']) {
      expect(body.areas[0]).not.toHaveProperty(field)
    }
  })

  it('trims the payload to the contract for a MANAGER at the receiving venue (#353)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm2', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'] },
    })
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'RESTAURANT',
        colour: null,
        capacity: 10,
        floorPlanId: 'fp1',
        sortOrder: 0,
        notes: 'OWNER ONLY NOTE',
        ivvySpaceId: 42,
        isActive: true,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        deletedAt: null,
        floorPlan: { id: 'fp1', slug: 'restaurant', name: 'RESTAURANT PLAN' },
        venue: { id: 'v1', name: 'OWNER VENUE' },
        venueLinks: [
          { venueId: 'v1', isOwner: true, venue: { id: 'v1', name: 'OWNER VENUE' } },
          { venueId: 'v2', isOwner: false, venue: { id: 'v2', name: 'THIS VENUE' } },
          { venueId: 'v3', isOwner: false, venue: { id: 'v3', name: 'THIRD VENUE' } },
        ],
        components: [],
        partOfCombinations: [],
        feeds: [{ id: 'f1', name: 'OWNER CALENDAR', url: 'https://example.test/a.ics' }],
      },
    ])
    const res = await GET(new NextRequest('http://localhost/api/admin/areas?venueId=v1'))
    const body = await res.json()
    // A MANAGER acts for their own venue only, whatever the query names.
    expect(body.venueId).toBe('v2')
    expect(body.areas[0]).toMatchObject({
      id: 'a1',
      ownerVenueId: 'v1',
      ownerVenueName: 'OWNER VENUE',
      isOwner: false,
      capacity: 10,
    })
    expect(body.areas[0].feeds).toEqual([])
    for (const field of [
      'notes',
      'ivvySpaceId',
      'venueLinks',
      'sharedWith',
      'venue',
      'createdAt',
      'updatedAt',
      'deletedAt',
    ]) {
      expect(body.areas[0]).not.toHaveProperty(field)
    }
  })
})

describe('POST /api/admin/areas', () => {
  it('creates the owner AreaVenue link so the union read is uniform', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'NEW ROOM' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.areaVenue.create).toHaveBeenCalledWith({
      data: { areaId: 'a1', venueId: 'v1', isOwner: true },
    })
  })

  it('creates the room from an unmapped iVvy space', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst
      .mockResolvedValueOnce(null) // no live room maps the space
      .mockResolvedValueOnce(null) // no soft-deleted room holds the key
      .mockResolvedValueOnce({ sortOrder: 2 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'THE LANDING', ivvySpaceId: 113590 }),
    })
  })

  it('names the existing room when the space is already mapped', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst.mockResolvedValueOnce({ id: 'a1', name: 'THE LANDING' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('SPACE #113590 IS ALREADY MAPPED TO THE LANDING')
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('releases a soft-deleted room mapping before creating', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst
      .mockResolvedValueOnce(null) // no live room maps the space
      .mockResolvedValueOnce({ id: 'old' }) // a soft-deleted room holds the unique key
      .mockResolvedValueOnce({ sortOrder: 0 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'old' },
      data: { ivvySpaceId: null },
    })
  })

  it('rejects a non-integer iVvy space id', async () => {
    getServerSession.mockResolvedValue(adminSession)
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ROOM', ivvySpaceId: 1.5 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('IVVY SPACE IDS MUST BE WHOLE NUMBERS')
  })

  it('requires settings.integrations.manage when creating a room with an iVvy space', async () => {
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('ONLY A SETTINGS MANAGER CAN MAP AN IVVY SPACE')
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('still lets a manager create a room without an iVvy space', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'NEW ROOM' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'NEW ROOM', ivvySpaceId: null }),
    })
  })

  it('is forbidden for a manager without access', async () => {
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ROOM', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('writes combination rows in the submitted order', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'MAIN DINING', isActive: true, components: [] },
      { id: 'c2', name: 'BAR', isActive: true, components: [] },
    ])
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Restaurant', componentAreaIds: ['c2', 'c1'] }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.areaCombinationItem.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        create: { combinationAreaId: 'a1', componentAreaId: 'c2', sortOrder: 0 },
      }),
    )
    expect(prisma.areaCombinationItem.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        create: { combinationAreaId: 'a1', componentAreaId: 'c1', sortOrder: 1 },
      }),
    )
  })

  it('creates a plain room when componentAreaIds is omitted', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'PLAIN ROOM' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.areaCombinationItem.upsert).not.toHaveBeenCalled()
  })

  it('rejects a one-room combination', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'RESTAURANT', componentAreaIds: ['c1'] }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('A COMBINATION NEEDS AT LEAST TWO ROOMS')
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('rejects a component that is not a live room in this venue', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.findMany.mockResolvedValue([])
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'RESTAURANT', componentAreaIds: ['c1', 'c2'] }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ROOM NOT FOUND IN THIS VENUE')
  })

  it('rejects an inactive component', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'MAIN DINING', isActive: true, components: [] },
      { id: 'c2', name: 'BAR', isActive: false, components: [] },
    ])
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'RESTAURANT', componentAreaIds: ['c1', 'c2'] }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ROOM INACTIVE — ACTIVATE IT FIRST')
  })

  it('rejects a component that is already a combination', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'MAIN DINING', isActive: true, components: [] },
      { id: 'c2', name: 'RESTAURANT', isActive: true, components: [{ id: 'x' }] },
    ])
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'BIG RESTAURANT', componentAreaIds: ['c1', 'c2'] }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ROOM IS ALREADY A COMBINATION — ONE LEVEL ONLY')
  })
})
