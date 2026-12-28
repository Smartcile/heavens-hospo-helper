import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, getVenueWeather } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getVenueWeather: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
// Real venue scoping: the GET must prove ADMIN/query resolution.
vi.mock('@/lib/weather.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/weather.server')>('@/lib/weather.server')
  return { ...actual, getVenueWeather }
})

import { GET } from './route'

const RESULT = {
  configured: true,
  venue: { id: 'v1', name: 'DECK', timezone: 'Pacific/Auckland', locationLabel: 'DEVONPORT', latitude: -36.8, longitude: 174.7, weatherEnabled: true },
  fetchedAt: '2026-12-05T00:00:00.000Z',
  expiresAt: '2026-12-05T00:30:00.000Z',
  stale: false,
  error: null,
  current: null,
  days: [],
  rules: [],
}

function req(url = 'http://localhost/api/admin/weather') {
  return new NextRequest(url)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  getVenueWeather.mockResolvedValue(RESULT)
})

describe('GET /api/admin/weather', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
    expect(getVenueWeather).not.toHaveBeenCalled()
  })

  it('requires the dashboard read grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
    expect(getVenueWeather).not.toHaveBeenCalled()
  })

  it('rejects a venue the session cannot scope to', async () => {
    const res = await GET(req('http://localhost/api/admin/weather?venueId=v3'))
    expect(res.status).toBe(403)
    expect(getVenueWeather).not.toHaveBeenCalled()
  })

  it('resolves the ADMIN query venue and passes days through', async () => {
    const res = await GET(req('http://localhost/api/admin/weather?venueId=v2&days=7'))
    expect(res.status).toBe(200)
    expect(getVenueWeather).toHaveBeenCalledWith('v2', { days: 7 })
    expect(await res.json()).toMatchObject({ configured: true, stale: false })
  })

  it('passes a provider failure through as 502, not an empty 200', async () => {
    getVenueWeather.mockRejectedValueOnce(new Error('offline'))
    expect((await GET(req())).status).toBe(502)
  })
})
