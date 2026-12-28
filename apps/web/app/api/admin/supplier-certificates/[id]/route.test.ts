import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  getSupplierCertificate,
  updateSupplierCertificate,
  softDeleteSupplierCertificate,
  certificateTodayForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getSupplierCertificate: vi.fn(),
  updateSupplierCertificate: vi.fn(),
  softDeleteSupplierCertificate: vi.fn(),
  certificateTodayForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/supplier-certificates.server', () => ({
  getSupplierCertificate,
  updateSupplierCertificate,
  softDeleteSupplierCertificate,
  certificateTodayForVenue,
}))

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'c1' } }
const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const putReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getSupplierCertificate.mockResolvedValue({ ok: true, certificate: { id: 'c1', title: 'CERT' } })
  updateSupplierCertificate.mockResolvedValue({ ok: true, certificate: { id: 'c1', title: 'CERT' } })
  softDeleteSupplierCertificate.mockResolvedValue({ ok: true })
  certificateTodayForVenue.mockResolvedValue('2026-12-15')
})

describe('GET /api/admin/supplier-certificates/[id]', () => {
  it('requires session, view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req(), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req(), params)).status).toBe(403)
  })

  it('returns the certificate or passes through 404', async () => {
    const res = await GET(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(getSupplierCertificate).toHaveBeenCalledWith({ id: 'c1', venueId: 'v1', today: '2026-12-15' })
    getSupplierCertificate.mockResolvedValue({ ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' })
    expect((await GET(req(), params)).status).toBe(404)
  })
})

describe('PUT /api/admin/supplier-certificates/[id]', () => {
  it('requires the edit grant, a body and venue scope', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({}), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    expect((await PUT({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2' }), params)).status).toBe(403)
  })

  it('updates with the scoped venue, actor and today', async () => {
    const res = await PUT(putReq({ venueId: 'v1', supplierId: 's1', title: 'CERT' }), params)
    expect(res.status).toBe(200)
    expect(updateSupplierCertificate).toHaveBeenCalledWith(expect.objectContaining({
      id: 'c1',
      venueId: 'v1',
      actorId: 'u1',
      today: '2026-12-15',
    }))
    expect(await res.json()).toEqual({ certificate: { id: 'c1', title: 'CERT' } })
  })

  it('passes through errors', async () => {
    updateSupplierCertificate.mockResolvedValue({ ok: false, status: 400, error: 'SUPPLIER NOT FOUND IN THIS VENUE' })
    expect((await PUT(putReq({ venueId: 'v1' }), params)).status).toBe(400)
  })
})

describe('DELETE /api/admin/supplier-certificates/[id]', () => {
  it('requires the edit grant and soft-deletes at the scoped venue', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req(), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    const res = await DELETE(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteSupplierCertificate).toHaveBeenCalledWith({ id: 'c1', venueId: 'v1' })
    softDeleteSupplierCertificate.mockResolvedValue({ ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' })
    expect((await DELETE(req(), params)).status).toBe(404)
  })
})
