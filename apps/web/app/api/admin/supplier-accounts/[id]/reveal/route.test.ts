import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
  revealSupplierAccountPassword,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  revealSupplierAccountPassword: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/supplier-accounts.server', () => ({ revealSupplierAccountPassword }))

import { POST } from './route'

const params = { params: { id: 'a1' } }
const revealReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/supplier-accounts/a1/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  revealSupplierAccountPassword.mockResolvedValue({ ok: true, password: 's3cret' })
})

describe('POST /api/admin/supplier-accounts/[id]/reveal', () => {
  it('requires session, credentials grant, venue scope and venue permission', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(revealReq({ venueId: 'v1' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(revealReq({ venueId: 'v1' }), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.credentials')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(revealReq({ venueId: 'v2' }), params)).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValue(false)
    expect((await POST(revealReq({ venueId: 'v1' }), params)).status).toBe(403)
    expect(revealSupplierAccountPassword).not.toHaveBeenCalled()
  })

  it('returns the decrypted password with Cache-Control: no-store and audits via the server helper', async () => {
    const res = await POST(revealReq({ venueId: 'v1' }), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(revealSupplierAccountPassword).toHaveBeenCalledWith({
      id: 'a1',
      venueId: 'v1',
      actorId: 'u1',
    })
    expect(await res.json()).toEqual({ password: 's3cret' })
  })

  it('passes through 404/409 errors with no-store headers', async () => {
    revealSupplierAccountPassword.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'PASSWORD CANNOT BE REVEALED — RE-ENTER IT',
    })
    const res = await POST(revealReq({ venueId: 'v1' }), params)
    expect(res.status).toBe(409)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ error: 'PASSWORD CANNOT BE REVEALED — RE-ENTER IT' })
  })
})
