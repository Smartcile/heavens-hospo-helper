import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    areaVenue: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    areaCombinationItem: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
      count: vi.fn(),
    },
    calendarFeed: { updateMany: vi.fn() },
    calendarEvent: { updateMany: vi.fn() },
    floorPlan: { findFirst: vi.fn() },
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    venueShareEvent: { create: vi.fn() },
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

import { DELETE, GET, PUT } from '@/app/api/admin/areas/[id]/route'

const params = { params: { id: 'a1' } }

function request(): NextRequest {
  return new NextRequest('http://localhost/api/admin/areas/a1', { method: 'DELETE' })
}

function transactionImpl(arg: unknown): unknown {
  return typeof arg === 'function'
    ? (arg as (tx: typeof prisma) => unknown)(prisma)
    : Promise.all(arg as unknown[])
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.area.findFirst.mockResolvedValue({ id: 'a1', venueId: 'v1' })
  prisma.areaVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venueShareEvent.create.mockResolvedValue({})
  prisma.calendarFeed.updateMany.mockResolvedValue({ count: 1 })
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 2 })
  prisma.area.update.mockResolvedValue({ id: 'a1' })
  prisma.area.findMany.mockResolvedValue([])
  prisma.venue.findFirst.mockResolvedValue({
    id: 'v1',
    name: 'ONE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
  })
  prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }, { id: 'v3' }])
  prisma.venueShareEvent.create.mockResolvedValue({})
  prisma.areaCombinationItem.findMany.mockResolvedValue([])
  prisma.areaCombinationItem.updateMany.mockResolvedValue({ count: 0 })
  prisma.areaCombinationItem.upsert.mockResolvedValue({})
  prisma.areaCombinationItem.count.mockResolvedValue(0)
  prisma.$transaction.mockImplementation(transactionImpl)
})

describe('GET /api/admin/areas/[id]', () => {
  it('returns component rooms and the combinations the room belongs to', async () => {
    prisma.area.findUnique.mockResolvedValue({
      id: 'a1',
      venueId: 'v1',
      name: 'RESTAURANT',
      floorPlan: null,
      feeds: [],
      components: [
        { componentArea: { id: 'c1', name: 'MAIN DINING', colour: null, isActive: true } },
        { componentArea: { id: 'c2', name: 'BAR', colour: '#222', isActive: true } },
      ],
      partOfCombinations: [{ combinationArea: { id: 'p1', name: 'WHOLE VENUE' } }],
    })

    const res = await GET(new NextRequest('http://localhost/api/admin/areas/a1'), params)
    expect(res!.status).toBe(200)
    const body = await res!.json()
    expect(body.area.components).toEqual([
      { id: 'c1', name: 'MAIN DINING', colour: null, isActive: true },
      { id: 'c2', name: 'BAR', colour: '#222', isActive: true },
    ])
    expect(body.area.usedIn).toEqual([{ id: 'p1', name: 'WHOLE VENUE' }])
    // The raw relation keys never leak into the API shape.
    expect(body.area.partOfCombinations).toBeUndefined()
  })
})

describe('DELETE /api/admin/areas/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await DELETE(request(), params)
    expect(res!.status).toBe(401)
  })

  it('returns the guard denial (e.g. a restricted manager without the grant)', async () => {
    guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await DELETE(request(), params)
    expect(res!.status).toBe(403)
    expect(prisma.calendarFeed.updateMany).not.toHaveBeenCalled()
  })

  it('refuses a room belonging to another venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.area.findFirst.mockResolvedValue({ id: 'a1', venueId: 'v2' })
    const res = await DELETE(request(), params)
    expect(res!.status).toBe(403)
    expect(prisma.area.update).not.toHaveBeenCalled()
  })

  it('unassigns the room feeds and marks them dismissed so the boot migration cannot re-create the room', async () => {
    const res = await DELETE(request(), params)
    expect(res!.status).toBe(200)
    expect(prisma.calendarFeed.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', deletedAt: null },
      data: { areaId: null, roomDismissed: true },
    })
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', deletedAt: null },
      data: { areaId: null },
    })
    expect(prisma.areaVenue.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('detaches combination links in both directions and reports affected combinations', async () => {
    prisma.areaCombinationItem.findMany.mockResolvedValue([
      // a1 is a component of RESTAURANT …
      {
        combinationAreaId: 'c1',
        componentAreaId: 'a1',
        combinationArea: { id: 'c1', name: 'RESTAURANT' },
      },
      // … and a combination of its own.
      {
        combinationAreaId: 'a1',
        componentAreaId: 'x1',
        combinationArea: { id: 'a1', name: 'FUNCTION ROOM' },
      },
    ])
    prisma.areaCombinationItem.count.mockResolvedValue(1)

    const res = await DELETE(request(), params)
    expect(res!.status).toBe(200)
    const body = await res!.json()
    expect(body).toMatchObject({
      success: true,
      combinationsAffected: 1,
      incomplete: ['RESTAURANT'],
    })
    expect(prisma.areaCombinationItem.updateMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        OR: [{ combinationAreaId: 'a1' }, { componentAreaId: 'a1' }],
      },
      data: { deletedAt: expect.any(Date) },
    })
  })
})

describe('PUT /api/admin/areas/[id]', () => {
  function putRequest(body: unknown): NextRequest {
    return new NextRequest('http://localhost/api/admin/areas/a1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  beforeEach(() => {
    prisma.areaVenue.findMany.mockResolvedValue([{ venueId: 'v1', isOwner: true }])
    prisma.areaVenue.upsert.mockResolvedValue({})
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
  })

  it('rejects a manager whose active venue does not own the room', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.area.findFirst.mockResolvedValue({ id: 'a1', venueId: 'v2' })
    const res = await PUT(putRequest({ name: 'X' }), params)
    expect(res!.status).toBe(403)
    expect(prisma.area.update).not.toHaveBeenCalled()
  })

  it('shares a room by upserting AreaVenue rows and soft-deletes removed shares', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
    })
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])
    prisma.areaVenue.findMany.mockResolvedValue([
      { venueId: 'v1', isOwner: true },
      { venueId: 'v3', isOwner: false },
    ])
    prisma.area.update.mockResolvedValue({ id: 'a1' })
    const res = await PUT(putRequest({ sharedVenueIds: ['v2'] }), params)
    expect(res!.status).toBe(200)
    expect(prisma.areaVenue.upsert).toHaveBeenCalledWith({
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v2' } },
      update: { isOwner: false, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v2', isOwner: false },
    })
    expect(prisma.areaVenue.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', venueId: { in: ['v3'] } },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
  })

  it('lets an owner-venue manager share with any live venue outside their session venues (#456)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.venue.findMany.mockResolvedValue([{ id: 'v9' }])
    prisma.area.update.mockResolvedValue({ id: 'a1' })

    const res = await PUT(putRequest({ sharedVenueIds: ['v9'] }), params)

    expect(res!.status).toBe(200)
    expect(prisma.venue.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['v9'] }, deletedAt: null, isActive: true },
      select: { id: true },
    })
    expect(prisma.areaVenue.upsert).toHaveBeenCalledWith({
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v9' } },
      update: { isOwner: false, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v9', isOwner: false },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scope: 'ROOMS', action: 'GRANT', targetVenueId: 'v9' }),
      }),
    )
  })

  it('still refuses an unknown or inactive share target', async () => {
    prisma.venue.findMany.mockResolvedValue([])

    const res = await PUT(putRequest({ sharedVenueIds: ['v9'] }), params)

    expect(res!.status).toBe(422)
    expect((await res!.json()).error).toBe('ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE')
    expect(prisma.area.update).not.toHaveBeenCalled()
  })

  it('replaces the component set and revives a re-added link by its unique key', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'MAIN DINING', isActive: true, components: [] },
      { id: 'c2', name: 'BAR', isActive: true, components: [] },
    ])
    prisma.area.update.mockResolvedValue({ id: 'a1' })

    const res = await PUT(putRequest({ componentAreaIds: ['c2', 'c1'] }), params)
    expect(res!.status).toBe(200)
    expect(prisma.areaCombinationItem.updateMany).toHaveBeenCalledWith({
      where: {
        combinationAreaId: 'a1',
        deletedAt: null,
        componentAreaId: { notIn: ['c2', 'c1'] },
      },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.areaCombinationItem.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { combinationAreaId_componentAreaId: { combinationAreaId: 'a1', componentAreaId: 'c2' } },
        update: { deletedAt: null, sortOrder: 0 },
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

  it('clears every component with an empty array', async () => {
    prisma.area.update.mockResolvedValue({ id: 'a1' })
    const res = await PUT(putRequest({ componentAreaIds: [] }), params)
    expect(res!.status).toBe(200)
    expect(prisma.areaCombinationItem.updateMany).toHaveBeenCalledWith({
      where: { combinationAreaId: 'a1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.areaCombinationItem.upsert).not.toHaveBeenCalled()
  })

  it('leaves the component links untouched when the field is omitted', async () => {
    prisma.area.update.mockResolvedValue({ id: 'a1' })
    const res = await PUT(putRequest({ name: 'NEW NAME' }), params)
    expect(res!.status).toBe(200)
    expect(prisma.areaCombinationItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.area.findMany).not.toHaveBeenCalled()
  })

  it('treats a null componentAreaIds as untouched, like an omitted field', async () => {
    prisma.area.update.mockResolvedValue({ id: 'a1' })
    const res = await PUT(putRequest({ componentAreaIds: null }), params)
    expect(res!.status).toBe(200)
    expect(prisma.areaCombinationItem.updateMany).not.toHaveBeenCalled()
    expect(prisma.area.findMany).not.toHaveBeenCalled()
  })

  it('keeps an existing component that is no longer visible to the venue', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'MAIN DINING', isActive: true, components: [] },
    ])
    prisma.areaCombinationItem.findMany
      .mockResolvedValueOnce([]) // the room is not part of another combination
      .mockResolvedValueOnce([{ componentAreaId: 'gone' }]) // an existing live link
    prisma.area.update.mockResolvedValue({ id: 'a1' })

    const res = await PUT(putRequest({ componentAreaIds: ['c1', 'gone'] }), params)

    expect(res!.status).toBe(200)
    // Visibility is only enforced for additions; the existing link is kept.
    expect(prisma.areaCombinationItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          combinationAreaId_componentAreaId: {
            combinationAreaId: 'a1',
            componentAreaId: 'gone',
          },
        },
        create: { combinationAreaId: 'a1', componentAreaId: 'gone', sortOrder: 1 },
      }),
    )
  })

  it('allows a component that already belongs to another combination', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'BAR', isActive: true, components: [] },
      { id: 'c2', name: 'DECK', isActive: true, components: [] },
    ])
    prisma.area.update.mockResolvedValue({ id: 'a1' })

    const res = await PUT(putRequest({ componentAreaIds: ['c1', 'c2'] }), params)

    expect(res!.status).toBe(200)
    expect(prisma.areaCombinationItem.upsert).toHaveBeenCalledTimes(2)
  })

  it('rejects a one-room component set', async () => {
    const res = await PUT(putRequest({ componentAreaIds: ['c1'] }), params)
    expect(res!.status).toBe(422)
    expect((await res!.json()).error).toBe('A COMBINATION NEEDS AT LEAST TWO ROOMS')
    expect(prisma.area.update).not.toHaveBeenCalled()
  })

  it('rejects combining a room with itself', async () => {
    const res = await PUT(putRequest({ componentAreaIds: ['a1', 'c1'] }), params)
    expect(res!.status).toBe(422)
    expect((await res!.json()).error).toBe('A ROOM CANNOT BE COMBINED WITH ITSELF')
  })

  it('rejects a component that is already a combination', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'BAR', isActive: true, components: [] },
      { id: 'c2', name: 'RESTAURANT', isActive: true, components: [{ id: 'x' }] },
    ])
    const res = await PUT(putRequest({ componentAreaIds: ['c1', 'c2'] }), params)
    expect(res!.status).toBe(422)
    expect((await res!.json()).error).toBe('ROOM IS ALREADY A COMBINATION — ONE LEVEL ONLY')
  })

  it('rejects making a room that is part of a combination into a combination', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'c1', name: 'BAR', isActive: true, components: [] },
      { id: 'c2', name: 'DECK', isActive: true, components: [] },
    ])
    prisma.areaCombinationItem.findMany.mockResolvedValue([
      { combinationArea: { id: 'r1', name: 'RESTAURANT' } },
    ])
    const res = await PUT(putRequest({ componentAreaIds: ['c1', 'c2'] }), params)
    expect(res!.status).toBe(422)
    expect((await res!.json()).error).toBe(
      'THIS ROOM IS PART OF RESTAURANT — A COMBINATION CANNOT BE A COMPONENT',
    )
    expect(prisma.area.update).not.toHaveBeenCalled()
  })
})
