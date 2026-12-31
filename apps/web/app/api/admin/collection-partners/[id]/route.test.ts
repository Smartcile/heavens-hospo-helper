import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  requireScopedVenueId,
} = vi.hoisted(() => ({
  prisma: {
    collectionPartner: { findFirst: vi.fn(), update: vi.fn() },
    collectionPickup: { count: vi.fn() },
    supplier: { findFirst: vi.fn() },
    guide: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ requireScopedVenueId }))

import { DELETE, PUT } from './route'

const params = { params: { id: 'cp1' } }
const putReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/collection-partners/cp1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
const delReq = (qs = '') =>
  new NextRequest(
    `http://localhost/api/admin/collection-partners/cp1${qs ? `?${qs}` : ''}`,
    { method: 'DELETE' },
  )

const ROW = {
  id: 'cp1',
  venueId: 'v1',
  name: 'KEGSTAR',
  email: null,
  phone: null,
  portalUrl: null,
  instructions: null,
  supplierId: null,
  guideId: null,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  supplier: null,
  guide: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
  prisma.collectionPartner.update.mockResolvedValue(ROW)
  prisma.collectionPickup.count.mockResolvedValue(0)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.guide.findFirst.mockResolvedValue({ id: 'g1' })
})

describe('PUT /api/admin/collection-partners/[id]', () => {
  it('requires session, edit grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2', name: 'X' }), params)).status).toBe(403)

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await PUT(putReq({ name: 'X' }), params)).status).toBe(403)
    expect(prisma.collectionPartner.update).not.toHaveBeenCalled()
  })

  it('rejects ALL VENUES with no venueId (VENUE_REQUIRED 400)', async () => {
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    const res = await PUT(putReq({ name: 'X' }), params)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), null)
  })

  it('returns 404 when the partner is missing in the scoped venue', async () => {
    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    const res = await PUT(putReq({ venueId: 'v1', name: 'X' }), params)
    expect(res.status).toBe(404)
    expect(prisma.collectionPartner.findFirst).toHaveBeenCalledWith({
      where: { id: 'cp1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
  })

  it('rejects invalid bodies, links and performs a partial update', async () => {
    expect((await PUT(putReq(null), params)).status).toBe(400)
    expect((await PUT(putReq({ venueId: 'v1', email: 'bad' }), params)).status).toBe(400)

    prisma.supplier.findFirst.mockResolvedValueOnce(null)
    expect(
      (await PUT(putReq({ venueId: 'v1', supplierId: 's-foreign' }), params)).status,
    ).toBe(400)

    prisma.guide.findFirst.mockResolvedValueOnce(null)
    expect((await PUT(putReq({ venueId: 'v1', guideId: 'g-other' }), params)).status).toBe(400)
    expect(prisma.collectionPartner.update).not.toHaveBeenCalled()

    const res = await PUT(
      putReq({ venueId: 'v1', name: ' konvoy ', email: '', isActive: false }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.collectionPartner.update).toHaveBeenCalledWith({
      where: { id: 'cp1' },
      data: { name: 'KONVOY', email: null, isActive: false },
      include: expect.any(Object),
    })
  })
})

describe('DELETE /api/admin/collection-partners/[id]', () => {
  it('requires session, edit grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await DELETE(delReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(delReq(), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    const all = await DELETE(delReq(), params)
    expect(all.status).toBe(400)
    expect(await all.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), null)

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await DELETE(delReq('venueId=v1'), params)).status).toBe(403)
    expect(prisma.collectionPartner.update).not.toHaveBeenCalled()
  })

  it('returns 404 when the partner is missing', async () => {
    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    expect((await DELETE(delReq('venueId=v1'), params)).status).toBe(404)
  })

  it('refuses to delete a partner with live pickups (409)', async () => {
    prisma.collectionPickup.count.mockResolvedValueOnce(2)
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'PARTNER HAS LIVE PICKUPS — CANCEL OR DELETE THEM FIRST',
    })
    expect(prisma.collectionPartner.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a partner with no live pickups', async () => {
    prisma.collectionPartner.update.mockResolvedValueOnce({ ...ROW, deletedAt: new Date() })
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(prisma.collectionPickup.count).toHaveBeenCalledWith({
      where: { partnerId: 'cp1', venueId: 'v1', deletedAt: null },
    })
    expect(prisma.collectionPartner.update).toHaveBeenCalledWith({
      where: { id: 'cp1' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
