import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  getManagerChange,
  updateManagerChange,
  softDeleteManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getManagerChange: vi.fn(),
  updateManagerChange: vi.fn(),
  softDeleteManagerChange: vi.fn(),
  managerChangeTodayForVenue: vi.fn(),
  venueHolidayKeys: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/manager-changes.server', () => ({
  getManagerChange,
  updateManagerChange,
  softDeleteManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
}))

import { DELETE, GET, PUT } from './route'

const params = { params: { id: 'c1' } }
const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const bodyReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getManagerChange.mockResolvedValue({ ok: true, change: { id: 'c1' } })
  updateManagerChange.mockResolvedValue({ ok: true, change: { id: 'c1' } })
  softDeleteManagerChange.mockResolvedValue({ ok: true })
  managerChangeTodayForVenue.mockResolvedValue('2026-12-16')
  venueHolidayKeys.mockResolvedValue(['2026-12-25'])
})

describe('GET /api/admin/manager-changes/[id]', () => {
  it('requires a session and the view grant', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(getManagerChange).not.toHaveBeenCalled()
  })

  it('404s a change outside the scoped venue', async () => {
    getManagerChange.mockResolvedValue({ ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' })
    expect((await GET(getReq('venueId=v1'), params)).status).toBe(404)
  })

  it('includes sensitive fields only for an editor', async () => {
    await GET(getReq('venueId=v1'), params)
    expect(getManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', venueId: 'v1', includeSensitive: true }),
    )

    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key !== 'team.licences.edit',
    )
    await GET(getReq('venueId=v1'), params)
    expect(getManagerChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'c1', venueId: 'v1', includeSensitive: false }),
    )
  })
})

describe('PUT /api/admin/manager-changes/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(bodyReq({ kind: 'TERMINATION' }), params)).status).toBe(403)
    expect(updateManagerChange).not.toHaveBeenCalled()
  })

  it('stamps the session actor and the scoped venue', async () => {
    const res = await PUT(
      bodyReq({ venueId: 'v1', kind: 'TERMINATION', effectiveFrom: '2026-12-18', actorId: 'spoofed' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(updateManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        venueId: 'v1',
        actorId: 'u1',
        today: '2026-12-16',
        holidays: ['2026-12-25'],
      }),
    )
  })

  it('passes a 404/422 through', async () => {
    updateManagerChange.mockResolvedValue({ ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' })
    expect((await PUT(bodyReq({ kind: 'TERMINATION' }), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/manager-changes/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(getReq('venueId=v1'), params)).status).toBe(403)
    expect(softDeleteManagerChange).not.toHaveBeenCalled()
  })

  it('soft-deletes at the scoped venue', async () => {
    const res = await DELETE(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteManagerChange).toHaveBeenCalledWith({ id: 'c1', venueId: 'v1' })
  })
})
