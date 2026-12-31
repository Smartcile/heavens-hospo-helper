import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  staffSummaryForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId: mocks.resolveScopedVenueId }))
vi.mock('@/lib/staff-directory.server', () => ({
  staffSummaryForVenue: mocks.staffSummaryForVenue,
}))

import { GET } from './route'

function req(url = 'http://localhost/api/admin/staff/s1/summary'): NextRequest {
  return new NextRequest(url)
}

const summary = { venueId: 'v1', venueName: 'MAIN', boxes: [], person: { id: 's1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.staffSummaryForVenue.mockResolvedValue(summary)
})

describe('GET /api/admin/staff/[id]/summary', () => {
  it('401s without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(401)
  })

  it('returns the guard 403 response when team.staff.view is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staff.view')
    expect(mocks.staffSummaryForVenue).not.toHaveBeenCalled()
  })

  it('403s when the venue scope cannot be resolved', async () => {
    mocks.resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(403)
    expect(mocks.staffSummaryForVenue).not.toHaveBeenCalled()
  })

  it('404s when the person is outside the venue scope', async () => {
    mocks.staffSummaryForVenue.mockResolvedValue(null)
    const res = await GET(req(), { params: { id: 'other' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('uses the resolved venue + viewer for the shared builder and returns no-store', async () => {
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(summary)
    expect(mocks.staffSummaryForVenue).toHaveBeenCalledWith('v1', 's1', {
      staffId: 'm1',
      includeAdminOnly: true,
    })
  })
})
