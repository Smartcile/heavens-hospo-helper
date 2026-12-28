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
vi.mock('@/lib/weather.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/weather.server')>('@/lib/weather.server')
  return { ...actual, getVenueWeather }
})

import { POST } from './route'

function req(body: unknown = {}) {
  return new NextRequest('http://localhost/api/admin/weather/rules/test', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  getVenueWeather.mockResolvedValue({
    configured: true,
    stale: false,
    error: null,
    fetchedAt: '2026-12-05T00:00:00.000Z',
    current: null,
    days: [],
  })
})

describe('POST /api/admin/weather/rules/test', () => {
  it('requires a session and the read grant', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(req())).status).toBe(401)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(req())).status).toBe(403)
  })

  it('evaluates the ADMIN-selected venue B', async () => {
    const res = await POST(req({ venueId: 'v2', days: 5 }))
    expect(res.status).toBe(200)
    expect(getVenueWeather).toHaveBeenCalledWith('v2', { days: 5 })
    expect(await res.json()).toMatchObject({ configured: true, days: [] })
  })

  it('refuses an inaccessible ADMIN venue', async () => {
    expect((await POST(req({ venueId: 'v3' }))).status).toBe(403)
    expect(getVenueWeather).not.toHaveBeenCalled()
  })

  it('keeps a MANAGER on their effective venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    await POST(req({ venueId: 'v2' }))
    expect(getVenueWeather.mock.calls[0][0]).toBe('v1')
  })
})
