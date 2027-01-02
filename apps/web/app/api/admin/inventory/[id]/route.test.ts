import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission, findInventoryBlockers } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
    collectionPartner: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  findInventoryBlockers: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission,
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/inventory-usage.server', () => ({ findInventoryBlockers }))

import { DELETE, PUT } from './route'

const SESSION = { user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } }

function deleteReq(permanent = false) {
  return new NextRequest(
    `http://localhost/api/admin/inventory/i1${permanent ? '?permanent=1' : ''}`,
    { method: 'DELETE' },
  )
}

const params = { params: { id: 'i1' } }

describe('/api/admin/inventory/[id] DELETE — in-use protection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.inventoryItem.findFirst.mockResolvedValue({ id: 'i1', venueId: 'v1' })
    prisma.inventoryItem.update.mockResolvedValue({ id: 'i1', deletedAt: new Date() })
    prisma.inventoryItem.delete.mockResolvedValue({ id: 'i1' })
    findInventoryBlockers.mockResolvedValue([])
  })

  it('soft-deletes an item with no references', async () => {
    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(findInventoryBlockers).toHaveBeenCalledWith('i1', { includeDeletedParents: false })
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.inventoryItem.delete).not.toHaveBeenCalled()
  })

  it('returns 409 with structured blockers instead of deleting', async () => {
    findInventoryBlockers.mockResolvedValue([
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '/admin/ops?tab=inventory&sub=recipes' },
      { kind: 'STOCKTAKE', count: 1, label: 'Counted in a stocktake', href: '/admin/ops?tab=inventory&sub=stocktake' },
    ])

    const res = await DELETE(deleteReq(), params)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body).toEqual({
      error: 'IN USE',
      blockers: [
        { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '/admin/ops?tab=inventory&sub=recipes' },
        { kind: 'STOCKTAKE', count: 1, label: 'Counted in a stocktake', href: '/admin/ops?tab=inventory&sub=stocktake' },
      ],
    })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.delete).not.toHaveBeenCalled()
  })

  it('also protects the permanent-purge path', async () => {
    findInventoryBlockers.mockResolvedValue([
      { kind: 'FLOOR_PLAN_ELEMENT', count: 1, label: 'Used on a floor plan element', href: '/admin/events?tab=rooms' },
    ])

    const res = await DELETE(deleteReq(true), params)

    expect(res.status).toBe(409)
    expect(prisma.inventoryItem.delete).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('allows a soft delete but blocks a purge when only a soft-deleted parent references it', async () => {
    findInventoryBlockers.mockImplementation(
      async (_id: string, options?: { includeDeletedParents?: boolean }) =>
        options?.includeDeletedParents
          ? [{ kind: 'SUPPLIER_CODE', count: 1, label: 'Has a supplier code', href: '/admin/ops?tab=inventory&sub=suppliers' }]
          : [],
    )

    const soft = await DELETE(deleteReq(), params)
    expect(soft.status).toBe(200)
    expect(findInventoryBlockers).toHaveBeenCalledWith('i1', { includeDeletedParents: false })

    const purge = await DELETE(deleteReq(true), params)
    expect(purge.status).toBe(409)
    expect(findInventoryBlockers).toHaveBeenCalledWith('i1', { includeDeletedParents: true })
    expect(prisma.inventoryItem.delete).not.toHaveBeenCalled()
  })

  it('purges a deleted item when nothing references it', async () => {
    const res = await DELETE(deleteReq(true), params)

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.delete).toHaveBeenCalledWith({ where: { id: 'i1' } })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('finds the item without a deletedAt filter so a soft-deleted row can be purged', async () => {
    await DELETE(deleteReq(true), params)

    expect(prisma.inventoryItem.findFirst).toHaveBeenCalledWith({
      where: { id: 'i1' },
      select: { id: true, venueId: true },
    })
  })

  it('refuses a manager deleting another venue’s item before checking usage', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'MANAGER', venueId: 'v2' } })

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(403)
    expect(findInventoryBlockers).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('lets a manager delete an item in their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'MANAGER', venueId: 'v1' } })

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.update).toHaveBeenCalled()
  })

  it('returns 404 when the item does not exist', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue(null)

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(404)
    expect(findInventoryBlockers).not.toHaveBeenCalled()
  })

  it('returns 401 without a session and 403 when access is denied', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }))
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(prisma.inventoryItem.findFirst).not.toHaveBeenCalled()
  })
})

describe('/api/admin/inventory/[id] PUT — keg fields (#662)', () => {
  const putReq = (body: unknown) =>
    new NextRequest('http://localhost/api/admin/inventory/i1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.inventoryItem.findFirst.mockResolvedValue({ id: 'i1', venueId: 'v1' })
    prisma.inventoryItem.update.mockResolvedValue({ id: 'i1' })
    prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
  })

  it('requires session, edit grant and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue(SESSION)
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }))
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(403)
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('saves valid keg size, brand and venue-owned partner', async () => {
    const res = await PUT(
      putReq({ kegSizeLitres: '30', kegBrand: ' LION ', collectionPartnerId: 'cp1' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.collectionPartner.findFirst).toHaveBeenCalledWith({
      where: { id: 'cp1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i1' },
      data: expect.objectContaining({
        kegSizeLitres: 30,
        kegBrand: 'LION',
        collectionPartnerId: 'cp1',
      }),
      include: { category: true },
    })
  })

  it('clears keg fields when blank or null', async () => {
    await PUT(
      putReq({ kegSizeLitres: '', kegBrand: '', collectionPartnerId: '' }),
      params,
    )
    expect(prisma.collectionPartner.findFirst).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i1' },
      data: expect.objectContaining({
        kegSizeLitres: null,
        kegBrand: null,
        collectionPartnerId: null,
      }),
      include: { category: true },
    })
  })

  it('rejects invalid keg sizes, non-text brands and foreign partners with 400', async () => {
    for (const bad of [0, 101, 'abc']) {
      const res = await PUT(putReq({ kegSizeLitres: bad }), params)
      expect(res.status, String(bad)).toBe(400)
    }
    expect((await PUT(putReq({ kegBrand: 5 }), params)).status).toBe(400)

    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    const foreign = await PUT(putReq({ collectionPartnerId: 'cp-other' }), params)
    expect(foreign.status).toBe(400)
    expect(await foreign.json()).toEqual({
      error: 'COLLECTION PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE',
    })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })
})
