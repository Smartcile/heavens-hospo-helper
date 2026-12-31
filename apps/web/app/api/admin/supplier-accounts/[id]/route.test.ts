import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  updateSupplierAccount,
  softDeleteSupplierAccount,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  updateSupplierAccount: vi.fn(),
  softDeleteSupplierAccount: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/supplier-accounts.server', () => ({
  updateSupplierAccount,
  softDeleteSupplierAccount,
}))

import { DELETE, PUT } from './route'

const params = { params: { id: 'a1' } }
const putReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/supplier-accounts/a1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
const deleteReq = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/supplier-accounts/a1${qs ? `?${qs}` : ''}`, {
    method: 'DELETE',
  })

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  updateSupplierAccount.mockResolvedValue({
    ok: true,
    account: {
      id: 'a1',
      supplierId: 's1',
      label: 'BIDFOOD PORTAL',
      sortOrder: 0,
      hasUsername: true,
      hasPassword: false,
      url: null,
      username: null,
      notes: null,
    },
  })
  softDeleteSupplierAccount.mockResolvedValue({ ok: true })
})

describe('PUT /api/admin/supplier-accounts/[id]', () => {
  it('requires session, credentials grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({ label: 'X' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({ label: 'X' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.credentials')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2', label: 'X' }), params)).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValue(false)
    expect((await PUT(putReq({ venueId: 'v1', label: 'X' }), params)).status).toBe(403)
    expect(updateSupplierAccount).not.toHaveBeenCalled()
  })

  it('patches the account in the scoped venue and never echoes the envelope', async () => {
    const res = await PUT(
      putReq({ venueId: 'v1', label: 'New', clearPassword: true, notes: null }),
      params,
    )
    expect(res.status).toBe(200)
    expect(updateSupplierAccount).toHaveBeenCalledWith({
      id: 'a1',
      venueId: 'v1',
      canSeeCredentials: true,
      input: expect.objectContaining({ label: 'New', clearPassword: true, notes: null }),
    })
    const body = await res.json()
    expect(body.account.hasPassword).toBe(false)
    expect(JSON.stringify(body)).not.toContain('passwordEncrypted')
    expect(JSON.stringify(body)).not.toContain('v1:')
  })

  it('rejects invalid bodies and passes through server errors', async () => {
    expect((await PUT(putReq(null), params)).status).toBe(400)

    updateSupplierAccount.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'CANNOT SET AND CLEAR THE PASSWORD AT THE SAME TIME',
    })
    const res = await PUT(
      putReq({ venueId: 'v1', password: 'x', clearPassword: true }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('CANNOT SET AND CLEAR THE PASSWORD AT THE SAME TIME')
  })
})

describe('DELETE /api/admin/supplier-accounts/[id]', () => {
  it('requires session, credentials grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(deleteReq(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.credentials')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await DELETE(deleteReq('venueId=v2'), params)).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValue(false)
    expect((await DELETE(deleteReq('venueId=v1'), params)).status).toBe(403)
    expect(softDeleteSupplierAccount).not.toHaveBeenCalled()
  })

  it('soft-deletes in the scoped venue and passes through 404', async () => {
    const res = await DELETE(deleteReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteSupplierAccount).toHaveBeenCalledWith({ id: 'a1', venueId: 'v1' })
    expect(await res.json()).toEqual({ ok: true })

    softDeleteSupplierAccount.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'ACCOUNT NOT FOUND',
    })
    const missing = await DELETE(deleteReq('venueId=v1'), params)
    expect(missing.status).toBe(404)
  })
})
