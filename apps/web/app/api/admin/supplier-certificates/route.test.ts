import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listSupplierCertificates,
  createSupplierCertificate,
  certificateTodayForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listSupplierCertificates: vi.fn(),
  createSupplierCertificate: vi.fn(),
  certificateTodayForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/supplier-certificates.server', () => ({
  listSupplierCertificates,
  createSupplierCertificate,
  certificateTodayForVenue,
}))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const SUMMARY = { total: 0, expired: 0, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 0 }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listSupplierCertificates.mockResolvedValue({ items: [], summary: SUMMARY, suppliers: [], today: '2026-12-15' })
  createSupplierCertificate.mockResolvedValue({ ok: true, certificate: { id: 'c1' } })
  certificateTodayForVenue.mockResolvedValue('2026-12-15')
})

describe('GET /api/admin/supplier-certificates', () => {
  it('requires session, inventory view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns items, summary, suppliers, canEdit and today with filters', async () => {
    const res = await GET(getReq('venueId=v1&supplierId=s1&status=expiring'))
    expect(res.status).toBe(200)
    expect(listSupplierCertificates).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-15',
      filters: { supplierId: 's1', status: 'EXPIRING' },
    })
    expect(await res.json()).toEqual({
      items: [],
      summary: SUMMARY,
      suppliers: [],
      canEdit: true,
      today: '2026-12-15',
    })
  })

  it('ignores unknown status filters and reports canEdit=false for view-only managers', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) => key !== 'ops.inventory.edit')
    const data = await (await GET(getReq('status=nonsense'))).json()
    expect(listSupplierCertificates).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-15',
      filters: { supplierId: undefined, status: undefined },
    })
    expect(data.canEdit).toBe(false)
  })
})

describe('POST /api/admin/supplier-certificates', () => {
  it('requires the inventory edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ supplierId: 's1', title: 'CERT' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
  })

  it('rejects invalid bodies and out-of-scope venues', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2' }))).status).toBe(403)
  })

  it('creates a certificate stamped with the session actor and venue today', async () => {
    const res = await POST(postReq({ venueId: 'v1', supplierId: 's1', title: 'CERT', kind: 'OTHER' }))
    expect(res.status).toBe(201)
    expect(createSupplierCertificate).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 'v1',
      actorId: 'u1',
      today: '2026-12-15',
    }))
    expect(await res.json()).toEqual({ certificate: { id: 'c1' } })
  })

  it('passes through validation errors', async () => {
    createSupplierCertificate.mockResolvedValue({ ok: false, status: 422, error: 'ADD A CERTIFICATE TITLE' })
    const res = await POST(postReq({ venueId: 'v1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('ADD A CERTIFICATE TITLE')
  })
})
