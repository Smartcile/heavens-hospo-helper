import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, getVenueWeather } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getVenueWeather: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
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
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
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
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await GET(req('http://localhost/api/admin/weather?venueId=v2'))
    expect(res.status).toBe(403)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
    )
  })

  it('returns the cached forecast and passes days through', async () => {
    const res = await GET(req('http://localhost/api/admin/weather?days=7'))
    expect(res.status).toBe(200)
    expect(getVenueWeather).toHaveBeenCalledWith('v1', { days: 7 })
    expect(await res.json()).toMatchObject({ configured: true, stale: false })
  })

  it('passes a provider failure through as 502, not an empty 200', async () => {
    getVenueWeather.mockRejectedValueOnce(new Error('offline'))
    expect((await GET(req())).status).toBe(502)
  })
})
