import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, readinessSummaries } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  readinessSummaries: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/position-requirements.server', () => ({ readinessSummaries }))

import { GET } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function request(url = 'http://localhost/api/admin/positions/readiness', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  readinessSummaries.mockResolvedValue({})
})

describe('GET /api/admin/positions/readiness', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request())
    expect(res.status).toBe(401)
  })

  it('returns the permission guard response unchanged', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(request())
    expect(res.status).toBe(403)
    expect(readinessSummaries).not.toHaveBeenCalled()
  })

  it('requires a venueId for an admin', async () => {
    const res = await GET(request())
    expect(res.status).toBe(400)
    expect(readinessSummaries).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue', async () => {
    const res = await GET(request('http://localhost/api/admin/positions/readiness?venueId=v2'))
    expect(res.status).toBe(200)
    expect(readinessSummaries).toHaveBeenCalledWith('v2')
  })

  it('refuses an admin reading a venue they cannot access', async () => {
    const res = await GET(request('http://localhost/api/admin/positions/readiness?venueId=v3'))
    expect(res.status).toBe(403)
    expect(readinessSummaries).not.toHaveBeenCalled()
  })

  it('honours a shared manager active-venue cookie', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(request('http://localhost/api/admin/positions/readiness?venueId=v1', 'admin-active-venue=v2'))
    expect(res.status).toBe(200)
    expect(readinessSummaries).toHaveBeenCalledWith('v1')
  })
})
