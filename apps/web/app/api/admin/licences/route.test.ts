import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listLicences,
  createLicence,
  licencePickerOptions,
  licenceTodayForVenue,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listLicences: vi.fn(),
  createLicence: vi.fn(),
  licencePickerOptions: vi.fn(),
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
vi.mock('@/lib/licences.server', () => ({
  listLicences,
  createLicence,
  licencePickerOptions,
  licenceTodayForVenue,
}))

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
  listLicences.mockResolvedValue({ items: [], summary: SUMMARY })
  createLicence.mockResolvedValue({ ok: true, licence: { id: 'l1' } })
  licencePickerOptions.mockResolvedValue({
    staffOptions: [{ id: 's1', name: 'JANE DOE' }],
    typeOptions: [{ id: 't1', name: 'LCQ' }],
  })
  licenceTodayForVenue.mockResolvedValue('2026-12-14')
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/licences', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(listLicences).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot scope to', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns rows, summary, pickers, flags and the venue-local today', async () => {
    const res = await GET(getReq('venueId=v1&staffId=s1&status=expired'))
    expect(res.status).toBe(200)
    expect(listLicences).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-14',
      filters: { staffId: 's1', status: 'EXPIRED' },
    })
    expect(await res.json()).toEqual({
      items: [],
      summary: SUMMARY,
      staffOptions: [{ id: 's1', name: 'JANE DOE' }],
      typeOptions: [{ id: 't1', name: 'LCQ' }],
      canEdit: true,
      today: '2026-12-14',
      timezone: 'Pacific/Auckland',
      notificationEmails: { dlc: null, police: null },
      venue: { name: null, address: null },
    })
  })

  it('exposes the venue notification emails and venue details additively', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      timezone: 'Pacific/Auckland',
      name: 'TEST VENUE',
      address: '1 Example Street',
      dlcNotificationEmail: 'dlc@example.org',
      policeNotificationEmail: 'police@example.org',
    })
    const data = await (await GET(getReq())).json()
    expect(data.notificationEmails).toEqual({ dlc: 'dlc@example.org', police: 'police@example.org' })
    expect(data.venue).toEqual({ name: 'TEST VENUE', address: '1 Example Street' })
  })

  it('reports canEdit=false for a view-only manager', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key !== 'team.licences.edit',
    )
    const data = await (await GET(getReq())).json()
    expect(data.canEdit).toBe(false)
  })
})

describe('POST /api/admin/licences', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ staffId: 's1' }))).status).toBe(403)
    expect(createLicence).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
  })

  it('stamps the session actor and the scoped venue', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        staffId: 's1',
        licenceTypeId: 't1',
        licenceNumber: 'LCQ-9',
        actorId: 'spoofed',
        today: '1999-01-01',
      }),
    )
    expect(res.status).toBe(201)
    expect(createLicence).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        actorId: 'u1',
        today: '2026-12-14',
        input: expect.objectContaining({ licenceNumber: 'LCQ-9' }),
      }),
    )
  })

  it('passes a 422 through', async () => {
    createLicence.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'THIS LICENCE TYPE REQUIRES AN EXPIRY DATE',
    })
    const res = await POST(postReq({ staffId: 's1', licenceTypeId: 't1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('REQUIRES AN EXPIRY DATE')
  })
})
