import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  updateSupplierDeliveryException,
  deleteSupplierDeliveryException,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  updateSupplierDeliveryException: vi.fn(),
  deleteSupplierDeliveryException: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/supplier-deliveries.server', () => ({
  updateSupplierDeliveryException,
  deleteSupplierDeliveryException,
}))

import { DELETE, PUT } from './route'

const putReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)
const delReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const ctx = { params: { id: 'e1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  updateSupplierDeliveryException.mockResolvedValue({ ok: true, exception: { id: 'e1', kind: 'NO_DELIVERY' } })
  deleteSupplierDeliveryException.mockResolvedValue({ ok: true })
})

describe('PUT /api/admin/supplier-delivery-exceptions/[id]', () => {
  it('requires session, edit grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({}), ctx)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({}), ctx)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
    guardAccess.mockResolvedValue(null)

    staffHasPermission.mockResolvedValue(false)
    expect((await PUT(putReq({}), ctx)).status).toBe(403)
    staffHasPermission.mockResolvedValue(true)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2' }), ctx)).status).toBe(403)
  })

  it('rejects invalid bodies and updates the exception', async () => {
    expect((await PUT(putReq(null), ctx)).status).toBe(400)

    const res = await PUT(putReq({ venueId: 'v1', kind: 'NO_DELIVERY', note: 'CLOSED' }), ctx)
    expect(res.status).toBe(200)
    expect(updateSupplierDeliveryException).toHaveBeenCalledWith({
      id: 'e1',
      venueId: 'v1',
      raw: { venueId: 'v1', kind: 'NO_DELIVERY', note: 'CLOSED' },
    })
    expect(await res.json()).toEqual({ exception: { id: 'e1', kind: 'NO_DELIVERY' } })
  })

  it('returns the server error status (404 / 422)', async () => {
    updateSupplierDeliveryException.mockResolvedValueOnce({ ok: false, status: 404, error: 'EXCEPTION NOT FOUND' })
    expect((await PUT(putReq({ note: 'X' }), ctx)).status).toBe(404)

    updateSupplierDeliveryException.mockResolvedValueOnce({
      ok: false,
      status: 422,
      error: 'CHANGED TIME NEEDS A START AND AN END TIME',
    })
    const res = await PUT(putReq({ kind: 'CHANGED_TIME' }), ctx)
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'CHANGED TIME NEEDS A START AND AN END TIME' })
  })
})

describe('DELETE /api/admin/supplier-delivery-exceptions/[id]', () => {
  it('requires edit grant and venue scope, then soft-deletes', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(delReq(), ctx)).status).toBe(403)
    guardAccess.mockResolvedValue(null)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await DELETE(delReq('venueId=v2'), ctx)).status).toBe(403)
    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })

    const res = await DELETE(delReq('venueId=v1'), ctx)
    expect(res.status).toBe(200)
    expect(deleteSupplierDeliveryException).toHaveBeenCalledWith({ id: 'e1', venueId: 'v1' })
    expect(await res.json()).toEqual({ ok: true })
  })

  it('returns 404 when the exception is missing', async () => {
    deleteSupplierDeliveryException.mockResolvedValue({ ok: false, status: 404, error: 'EXCEPTION NOT FOUND' })
    expect((await DELETE(delReq(), ctx)).status).toBe(404)
  })
})
