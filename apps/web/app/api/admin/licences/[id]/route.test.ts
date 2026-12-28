import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  getLicence,
  updateLicence,
  softDeleteLicence,
  licenceTodayForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getLicence: vi.fn(),
  updateLicence: vi.fn(),
  softDeleteLicence: vi.fn(),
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
vi.mock('@/lib/licences.server', () => ({
  getLicence,
  updateLicence,
  softDeleteLicence,
  licenceTodayForVenue,
}))

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'l1' } }
const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const bodyReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getLicence.mockResolvedValue({ ok: true, licence: { id: 'l1' } })
  updateLicence.mockResolvedValue({ ok: true, licence: { id: 'l1' } })
  softDeleteLicence.mockResolvedValue({ ok: true })
  licenceTodayForVenue.mockResolvedValue('2026-12-14')
})

describe('GET /api/admin/licences/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(getLicence).not.toHaveBeenCalled()
  })

  it('404s a licence outside the scoped venue', async () => {
    getLicence.mockResolvedValue({ ok: false, status: 404, error: 'LICENCE NOT FOUND' })
    expect((await GET(getReq(), params)).status).toBe(404)
  })

  it('returns the licence', async () => {
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(getLicence).toHaveBeenCalledWith({ id: 'l1', venueId: 'v1', today: '2026-12-14' })
  })
})

describe('PUT /api/admin/licences/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(bodyReq({ licenceTypeId: 't1' }), params)).status).toBe(403)
  })

  it('stamps the session actor', async () => {
    const res = await PUT(
      bodyReq({ venueId: 'v1', licenceTypeId: 't1', actorId: 'spoofed' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(updateLicence).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'l1', venueId: 'v1', actorId: 'u1', today: '2026-12-14' }),
    )
  })

  it('409s a licence recorded at another venue', async () => {
    updateLicence.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'THIS LICENCE IS RECORDED AT ANOTHER VENUE',
    })
    expect((await PUT(bodyReq({ licenceTypeId: 't1' }), params)).status).toBe(409)
  })
})

describe('DELETE /api/admin/licences/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(getReq('venueId=v1'), params)).status).toBe(403)
    expect(softDeleteLicence).not.toHaveBeenCalled()
  })

  it('soft-deletes at the scoped venue', async () => {
    const res = await DELETE(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteLicence).toHaveBeenCalledWith({ id: 'l1', venueId: 'v1' })
  })
})
