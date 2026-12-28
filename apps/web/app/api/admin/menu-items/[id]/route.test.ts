import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    menuItem: { findFirst: vi.fn(), update: vi.fn() },
    menuItemVenue: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    venueShareEvent: { create: vi.fn() },
    recipe: { count: vi.fn() },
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

import { PUT } from './route'

const req = (body: unknown = {}) =>
  ({
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  }) as unknown as NextRequest

const params = { params: { id: 'm1' } }

const ADMIN = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] } }

function venueRow(id: string) {
  return {
    id,
    name: id.toUpperCase(),
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
    sharedWooVenueId: null,
    sharedIvvyVenueId: null,
  }
}

describe('/api/admin/menu-items/[id] PUT', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(null)
    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm1',
      venueId: 'v1',
      servesMin: null,
      servesMax: null,
    })
    prisma.menuItem.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: 'm1', ...data }),
    )
    prisma.menuItemVenue.findMany.mockResolvedValue([])
    prisma.menuItemVenue.upsert.mockResolvedValue({})
    prisma.menuItemVenue.updateMany.mockResolvedValue({ count: 1 })
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => venueRow(where.id))
    prisma.venue.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id })),
    )
    prisma.venueShareEvent.create.mockResolvedValue({})
    prisma.recipe.count.mockResolvedValue(1)
  })

  it('rejects a negative minQty instead of coercing it to null', async () => {
    const res = await PUT(req({ minQty: -2 }), params)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'PRICING VALUES CANNOT BE NEGATIVE' })
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('rejects a negative leadTimeDays instead of coercing it to null', async () => {
    const res = await PUT(req({ leadTimeDays: -1 }), params)

    expect(res.status).toBe(400)
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('still saves valid pricing metadata', async () => {
    const res = await PUT(req({ minQty: 20, leadTimeDays: 2 }), params)

    expect(res.status).toBe(200)
    expect(prisma.menuItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ minQty: 20, leadTimeDays: 2 }),
      }),
    )
  })

  it('saves a normalised ledgerCategory, clears it when blank and leaves it untouched when omitted (#465)', async () => {
    await PUT(req({ ledgerCategory: '  bait   shop ' }), params)
    expect(prisma.menuItem.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ledgerCategory: 'BAIT SHOP' }),
      }),
    )

    await PUT(req({ ledgerCategory: '' }), params)
    expect(prisma.menuItem.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ledgerCategory: null }),
      }),
    )

    prisma.menuItem.update.mockClear()
    await PUT(req({ name: 'CANAPE' }), params)
    expect(prisma.menuItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ ledgerCategory: expect.anything() }),
      }),
    )
  })

  it('grants only the ADDITIONS and audits each one (#351)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([{ venueId: 'v3' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2', 'v3'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.menuItemVenue.upsert).toHaveBeenCalledWith({
      where: { menuItemId_venueId: { menuItemId: 'm1', venueId: 'v2' } },
      // A revive deliberately leaves priceOverride (and any receiver MUTE on a
      // live row) untouched.
      update: { isActive: true, deletedAt: null },
      create: { menuItemId: 'm1', venueId: 'v2' },
    })
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(1)
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'PRODUCTS',
        action: 'GRANT',
        itemCount: 1,
      }),
    })
  })

  it('soft-revokes only the REMOVALS and audits each one (#351)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([{ venueId: 'v2' }, { venueId: 'v3' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
    // Narrowed to this product — the venue's other shares must survive.
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v3',
        deletedAt: null,
        menuItem: { venueId: 'v1', deletedAt: null },
        menuItemId: { in: ['m1'] },
      },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(1)
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v3',
        scope: 'PRODUCTS',
        action: 'REVOKE',
        itemCount: 1,
      }),
    })
  })

  it('leaves a MUTED live target alone — an unchanged save re-grants nothing (#351)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([{ venueId: 'v2' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('re-sharing a revoked target revives the same row and keeps its override (#351)', async () => {
    // The revoked row is excluded from the live set, so the target is an addition.
    prisma.menuItemVenue.findMany.mockResolvedValue([])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2'] }), params)

    expect(res.status).toBe(200)
    const call = prisma.menuItemVenue.upsert.mock.calls[0][0]
    expect(call.where).toEqual({ menuItemId_venueId: { menuItemId: 'm1', venueId: 'v2' } })
    expect(call.update).toEqual({ isActive: true, deletedAt: null })
    expect(call.update).not.toHaveProperty('priceOverride')
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'GRANT', targetVenueId: 'v2' }),
    })
  })

  it('writes no share rows when sharedVenueIds is omitted or null (#351)', async () => {
    const omitted = await PUT(req({ name: 'CANAPE' }), params)
    const explicitNull = await PUT(req({ name: 'CANAPE', sharedVenueIds: null }), params)

    expect(omitted.status).toBe(200)
    expect(explicitNull.status).toBe(200)
    expect(prisma.menuItemVenue.findMany).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
  })

  it('refuses a malformed (non-array) share list instead of revoking everything (#351)', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([{ venueId: 'v2' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: 'v2' }), params)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'sharedVenueIds MUST BE AN ARRAY' })
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
  })

  it('revokes EVERY live target for [] without needing the PRODUCTS scope (#351)', async () => {
    // The source has stopped sharing products — cleanup must still work. An
    // empty list short-circuits validation (`canShareFromVenue` is never called)
    // while grants keep the both-venues/scope rule.
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      ...venueRow(where.id),
      sharingEnabled: false,
      sharingScopes: { products: false },
    }))
    prisma.menuItemVenue.findMany.mockResolvedValue([{ venueId: 'v2' }, { venueId: 'v3' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: [] }), params)

    expect(res.status).toBe(200)
    expect(prisma.venue.findMany).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledTimes(2)
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v2', menuItemId: { in: ['m1'] } }),
        data: { deletedAt: expect.any(Date), isActive: false },
      }),
    )
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v3', menuItemId: { in: ['m1'] } }),
        data: { deletedAt: expect.any(Date), isActive: false },
      }),
    )
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(2)
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ targetVenueId: 'v2', action: 'REVOKE', itemCount: 1 }),
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ targetVenueId: 'v3', action: 'REVOKE', itemCount: 1 }),
    })
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'GRANT' }),
    })
  })

  it('collapses duplicate targets into one grant (#351)', async () => {
    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2', 'v2', ' v2 '] }), params)

    expect(res.status).toBe(200)
    expect(prisma.menuItemVenue.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(1)
  })

  it('refuses an unknown/inactive target before any write (#351)', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2', 'v3'] }), params)

    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' })
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
  })

  it('refuses a target the manager cannot access (#351 keeps the both-venues rule)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'mg1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2'] }), params)

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' })
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
  })

  it('keeps the single-venue manager venue lock (#351)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'mg1', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'] },
    })

    const res = await PUT(req({ name: 'CANAPE', sharedVenueIds: ['v2'] }), params)

    expect(res.status).toBe(403)
    expect(prisma.menuItem.update).not.toHaveBeenCalled()
    expect(prisma.menuItemVenue.upsert).not.toHaveBeenCalled()
  })
})
