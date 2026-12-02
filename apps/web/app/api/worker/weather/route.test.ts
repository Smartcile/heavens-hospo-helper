import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getWorkerSession, getVenueWeather } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  getVenueWeather: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/weather.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/weather.server')>('@/lib/weather.server')
  return { ...actual, getVenueWeather }
})

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1' })
  getVenueWeather.mockResolvedValue({
    configured: true,
    venue: {
      id: 'v1',
      name: 'THE DECK',
      timezone: 'Pacific/Auckland',
      locationLabel: 'DEVONPORT',
      latitude: -36.8,
      longitude: 174.7,
      weatherEnabled: true,
    },
    fetchedAt: '2026-12-05T00:00:00.000Z',
    expiresAt: '2026-12-05T00:30:00.000Z',
    stale: false,
    error: null,
    current: null,
    days: [
      { day: { date: '2026-12-05' }, verdict: 'BAD' },
      { day: { date: '2026-12-06' }, verdict: null },
    ],
    rules: [{ id: 'r1', name: 'SECRET RULE' }],
  })
})

describe('GET /api/worker/weather', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
    expect(getVenueWeather).not.toHaveBeenCalled()
  })

  it('returns the venue-local today, days and verdicts but no coordinates/rules', async () => {
    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(getVenueWeather).toHaveBeenCalledWith('v1', { days: 7 })
    expect(body).toMatchObject({
      configured: true,
      venue: { name: 'THE DECK', locationLabel: 'DEVONPORT' },
      days: [
        { day: { date: '2026-12-05' }, verdict: 'BAD' },
        { day: { date: '2026-12-06' }, verdict: null },
      ],
    })
    expect(typeof body.today).toBe('string')
    expect(body).not.toHaveProperty('rules')
    expect(body.venue).not.toHaveProperty('latitude')
    expect(body.venue).not.toHaveProperty('longitude')
  })

  it('returns 502 when the provider has no cache', async () => {
    getVenueWeather.mockRejectedValueOnce(new Error('offline'))
    expect((await GET()).status).toBe(502)
  })
})
