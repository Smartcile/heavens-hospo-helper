import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, geocodeLocation } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  geocodeLocation: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/weather.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/weather.server')>('@/lib/weather.server')
  return { ...actual, geocodeLocation }
})

import { GET } from './route'

function req(query = '', venueId?: string) {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (venueId) params.set('venueId', venueId)
  return new NextRequest(`http://localhost/api/admin/weather/geocode?${params.toString()}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  geocodeLocation.mockResolvedValue([
    {
      id: 1,
      name: 'DEVONPORT',
      region: 'AUCKLAND',
      country: 'NEW ZEALAND',
      latitude: -36.8276,
      longitude: 174.7953,
      timezone: 'Pacific/Auckland',
      label: 'DEVONPORT · AUCKLAND · NEW ZEALAND',
    },
  ])
})

describe('GET /api/admin/weather/geocode', () => {
  it('requires a session + the read grant', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req('Devonport'))).status).toBe(401)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req('Devonport'))).status).toBe(403)
    expect(geocodeLocation).not.toHaveBeenCalled()
  })

  it('returns an empty list without a query', async () => {
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ results: [] })
    expect(geocodeLocation).not.toHaveBeenCalled()
  })

  it('resolves the ADMIN-selected venue query and maps results', async () => {
    const res = await GET(req('Devonport', 'v2'))
    expect(res.status).toBe(200)
    expect(geocodeLocation).toHaveBeenCalledWith('Devonport')
    expect((await res.json()).results[0]).toMatchObject({ name: 'DEVONPORT', latitude: -36.8276 })
  })

  it('refuses a venue query the ADMIN cannot access', async () => {
    expect((await GET(req('Devonport', 'v3'))).status).toBe(403)
    expect(geocodeLocation).not.toHaveBeenCalled()
  })
})
