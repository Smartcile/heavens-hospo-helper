import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listVenueLicences,
  createVenueLicence,
  licenceTodayForVenue,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listVenueLicences: vi.fn(),
  createVenueLicence: vi.fn(),
  licenceTodayForVenue: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/licences.server', () => ({ licenceTodayForVenue }))
vi.mock('@/lib/venue-licences.server', () => ({ listVenueLicences, createVenueLicence }))

import { GET, POST } from './route'

const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const SUMMARY = { total: 0, expired: 0, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 0 }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listVenueLicences.mockResolvedValue({ items: [], summary: SUMMARY })
  createVenueLicence.mockResolvedValue({ ok: true, licence: { id: 'vl1' } })
  licenceTodayForVenue.mockResolvedValue('2026-12-14')
  prisma.venue.findUnique.mockResolvedValue({
    timezone: 'Pacific/Auckland',
    name: 'TEST VENUE',
    address: '1 Example Street',
    sellsAlcohol: false,
  })
})

describe('GET /api/admin/venue-licences', () => {
  it('requires a session and the view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.licences.view')
    expect(listVenueLicences).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot scope to (MANAGER venue lock)', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
    expect(listVenueLicences).not.toHaveBeenCalled()
  })

  it('returns rows, summary, flags, the venue local today and the alcohol toggle', async () => {
    const res = await GET(getReq('venueId=v1&venueLicenceType=on licence&status=expired'))
    expect(res.status).toBe(200)
    expect(listVenueLicences).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-14',
      filters: { licenceType: 'ON-LICENCE', status: 'EXPIRED' },
    })
    expect(await res.json()).toEqual({
      items: [],
      summary: SUMMARY,
      canEdit: true,
      today: '2026-12-14',
      timezone: 'Pacific/Auckland',
      venue: { name: 'TEST VENUE', address: '1 Example Street', sellsAlcohol: false },
    })
  })

  it('reports canEdit=false for a view-only manager', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key !== 'team.licences.edit',
    )
    const data = await (await GET(getReq())).json()
    expect(data.canEdit).toBe(false)
  })
})

describe('POST /api/admin/venue-licences', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ licenceType: 'ON-LICENCE' }))).status).toBe(403)
    expect(createVenueLicence).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
  })

  it('stamps the session actor and the scoped venue', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        licenceType: 'on licence',
        licenceNumber: 'on-1',
        actorId: 'spoofed',
        today: '1999-01-01',
      }),
    )
    expect(res.status).toBe(201)
    expect(createVenueLicence).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        actorId: 'u1',
        today: '2026-12-14',
        input: expect.objectContaining({ licenceNumber: 'on-1' }),
      }),
    )
  })

  it('refuses a cross-venue create for a manager and writes nothing', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await POST(postReq({ venueId: 'v2', licenceType: 'ON-LICENCE' }))
    expect(res.status).toBe(403)
    expect(createVenueLicence).not.toHaveBeenCalled()
  })

  it('passes a 422 through', async () => {
    createVenueLicence.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'THE EXPIRY DATE CANNOT BE BEFORE THE ISSUE DATE',
    })
    const res = await POST(postReq({ licenceType: 'ON-LICENCE' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('CANNOT BE BEFORE')
  })
})
