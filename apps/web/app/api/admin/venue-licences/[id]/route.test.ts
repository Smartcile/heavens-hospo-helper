import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  getVenueLicence,
  updateVenueLicence,
  softDeleteVenueLicence,
  licenceTodayForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getVenueLicence: vi.fn(),
  updateVenueLicence: vi.fn(),
  softDeleteVenueLicence: vi.fn(),
  licenceTodayForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/licences.server', () => ({ licenceTodayForVenue }))
vi.mock('@/lib/venue-licences.server', () => ({
  getVenueLicence,
  updateVenueLicence,
  softDeleteVenueLicence,
}))

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'vl1' } }
const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const putReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getVenueLicence.mockResolvedValue({ ok: true, licence: { id: 'vl1' } })
  updateVenueLicence.mockResolvedValue({ ok: true, licence: { id: 'vl1' } })
  softDeleteVenueLicence.mockResolvedValue({ ok: true })
  licenceTodayForVenue.mockResolvedValue('2026-12-14')
})

describe('GET /api/admin/venue-licences/[id]', () => {
  it('requires a session, view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq(), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'), params)).status).toBe(403)
    expect(getVenueLicence).not.toHaveBeenCalled()
  })

  it('returns one licence scoped to the acting venue', async () => {
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(getVenueLicence).toHaveBeenCalledWith({
      id: 'vl1',
      venueId: 'v1',
      today: '2026-12-14',
    })
    expect(await res.json()).toEqual({ licence: { id: 'vl1' } })
  })

  it('passes a 404 for a cross-venue id through', async () => {
    getVenueLicence.mockResolvedValue({ ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' })
    expect((await GET(getReq(), params)).status).toBe(404)
  })
})

describe('PUT /api/admin/venue-licences/[id]', () => {
  it('requires the edit grant and a body', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({ licenceType: 'ON-LICENCE' }), params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    expect((await PUT({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
  })

  it('scopes to the requested venue and stamps the session actor', async () => {
    const res = await PUT(
      putReq({ venueId: 'v1', licenceType: 'OFF-LICENCE', actorId: 'spoofed' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(updateVenueLicence).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'vl1',
        venueId: 'v1',
        actorId: 'u1',
        today: '2026-12-14',
      }),
    )
  })

  it('passes a 422 validation failure through', async () => {
    updateVenueLicence.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'CHOOSE A VENUE LICENCE TYPE',
    })
    const res = await PUT(putReq({ venueId: 'v1' }), params)
    expect(res.status).toBe(422)
  })
})

describe('DELETE /api/admin/venue-licences/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(getReq(), params)).status).toBe(403)
    expect(softDeleteVenueLicence).not.toHaveBeenCalled()
  })

  it('soft deletes at the scoped venue', async () => {
    const res = await DELETE(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteVenueLicence).toHaveBeenCalledWith({ id: 'vl1', venueId: 'v1' })
    expect(await res.json()).toEqual({ ok: true })
  })
})
