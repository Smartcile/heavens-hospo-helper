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
    collectionPickup: { findFirst: vi.fn(), update: vi.fn() },
    collectionPartner: { findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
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

import { DELETE, PATCH } from './route'

const params = { params: { id: 'p1' } }
const patchReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/collection-pickups/p1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
const delReq = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/collection-pickups/p1${qs ? `?${qs}` : ''}`, {
    method: 'DELETE',
  })

const PARTNER = {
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

const UPDATED = {
  id: 'p1',
  venueId: 'v1',
  partnerId: 'cp1',
  status: 'BOOKED',
  pickupDate: null,
  reference: null,
  notes: null,
  createdById: null,
  bookedAt: new Date(),
  collectedAt: null,
  cancelledAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  partner: PARTNER,
  lines: [],
  createdBy: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.collectionPickup.findFirst.mockResolvedValue({ id: 'p1', status: 'REQUESTED' })
  prisma.collectionPickup.update.mockResolvedValue(UPDATED)
  prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
})

describe('PATCH /api/admin/collection-pickups/[id]', () => {
  it('requires session, edit grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await PATCH(patchReq({ action: 'BOOK' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PATCH(patchReq({ action: 'BOOK' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    const all = await PATCH(patchReq({ action: 'BOOK' }), params)
    expect(all.status).toBe(400)
    expect(await all.json()).toEqual({
      error: 'SELECT A VENUE IN THE LEFT PANEL',
      code: 'VENUE_REQUIRED',
    })

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await PATCH(patchReq({ venueId: 'v1', action: 'BOOK' }), params)).status).toBe(403)
    expect(prisma.collectionPickup.update).not.toHaveBeenCalled()
  })

  it('returns 404 when the pickup is missing in the venue and 400 on bad action/body', async () => {
    expect((await PATCH(patchReq(null), params)).status).toBe(400)

    prisma.collectionPickup.findFirst.mockResolvedValueOnce(null)
    expect((await PATCH(patchReq({ venueId: 'v1', action: 'BOOK' }), params)).status).toBe(404)

    prisma.collectionPickup.findFirst.mockResolvedValue({ id: 'p1', status: 'REQUESTED' })
    expect((await PATCH(patchReq({ venueId: 'v1', action: 'SHIP' }), params)).status).toBe(400)
    expect(prisma.collectionPickup.update).not.toHaveBeenCalled()
  })

  it('enforces server-side transitions with 409', async () => {
    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'COLLECTED' })
    const terminal = await PATCH(patchReq({ venueId: 'v1', action: 'CANCEL' }), params)
    expect(terminal.status).toBe(409)
    expect(await terminal.json()).toEqual({ error: 'CANNOT CHANGE A COLLECTED PICKUP TO CANCELLED' })

    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'BOOKED' })
    expect((await PATCH(patchReq({ venueId: 'v1', action: 'BOOK' }), params)).status).toBe(409)
    expect(prisma.collectionPickup.update).not.toHaveBeenCalled()
  })

  it('applies BOOK / COLLECT / CANCEL transitions with timestamps', async () => {
    const book = await PATCH(patchReq({ venueId: 'v1', action: 'BOOK' }), params)
    expect(book.status).toBe(200)
    expect(prisma.collectionPickup.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'BOOKED', bookedAt: expect.any(Date) },
      include: expect.any(Object),
    })

    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'BOOKED' })
    await PATCH(patchReq({ venueId: 'v1', action: 'COLLECT' }), params)
    expect(prisma.collectionPickup.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { status: 'COLLECTED', collectedAt: expect.any(Date) },
      }),
    )

    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'REQUESTED' })
    await PATCH(patchReq({ venueId: 'v1', action: 'CANCEL' }), params)
    expect(prisma.collectionPickup.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { status: 'CANCELLED', cancelledAt: expect.any(Date) },
      }),
    )
  })

  it('updates editable fields and validates partner, date and venue-owned lines', async () => {
    prisma.collectionPartner.findFirst.mockResolvedValueOnce(null)
    expect(
      (await PATCH(patchReq({ venueId: 'v1', partnerId: 'cp-foreign' }), params)).status,
    ).toBe(400)

    prisma.collectionPartner.findFirst.mockResolvedValue({ id: 'cp1' })
    expect((await PATCH(patchReq({ venueId: 'v1', pickupDate: 'bad' }), params)).status).toBe(400)

    prisma.inventoryItem.findMany.mockResolvedValueOnce([])
    const foreignItem = await PATCH(
      patchReq({
        venueId: 'v1',
        lines: [{ inventoryItemId: 'i1', qty: 2 }],
      }),
      params,
    )
    expect(foreignItem.status).toBe(400)
    expect(await foreignItem.json()).toEqual({ error: 'PICKUP LINES MUST BE LIVE ITEMS IN THIS VENUE' })

    const ok = await PATCH(
      patchReq({
        venueId: 'v1',
        partnerId: 'cp1',
        pickupDate: '2026-12-31',
        reference: ' REF-1 ',
        notes: '',
        lines: [{ inventoryItemId: 'i1', qty: 2 }],
      }),
      params,
    )
    expect(ok.status).toBe(200)
    expect(prisma.collectionPickup.update).toHaveBeenLastCalledWith({
      where: { id: 'p1' },
      data: {
        partnerId: 'cp1',
        pickupDate: new Date('2026-12-31T00:00:00.000Z'),
        reference: 'REF-1',
        notes: null,
        lines: {
          deleteMany: {},
          create: [{ inventoryItemId: 'i1', qty: 2, note: null }],
        },
      },
      include: expect.any(Object),
    })
  })
})

describe('DELETE /api/admin/collection-pickups/[id]', () => {
  it('requires session, edit grant, strict venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await DELETE(delReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(delReq(), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValueOnce({ error: 'VENUE_REQUIRED' })
    expect((await DELETE(delReq(), params)).status).toBe(400)

    requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await DELETE(delReq('venueId=v1'), params)).status).toBe(403)
    expect(prisma.collectionPickup.update).not.toHaveBeenCalled()
  })

  it('returns 404 when missing and 409 unless the pickup is REQUESTED', async () => {
    prisma.collectionPickup.findFirst.mockResolvedValueOnce(null)
    expect((await DELETE(delReq('venueId=v1'), params)).status).toBe(404)

    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'BOOKED' })
    const booked = await DELETE(delReq('venueId=v1'), params)
    expect(booked.status).toBe(409)
    expect(await booked.json()).toEqual({ error: 'ONLY REQUESTED PICKUPS CAN BE DELETED' })
    expect(prisma.collectionPickup.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a REQUESTED pickup', async () => {
    prisma.collectionPickup.findFirst.mockResolvedValueOnce({ id: 'p1', status: 'REQUESTED' })
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(prisma.collectionPickup.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
