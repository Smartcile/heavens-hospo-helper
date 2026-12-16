import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runWeatherSync } = vi.hoisted(() => ({ runWeatherSync: vi.fn() }))
vi.mock('@/lib/weather.server', () => ({ runWeatherSync }))

import { GET } from './route'

function req(url = 'http://localhost/api/cron/weather', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runWeatherSync.mockResolvedValue([
    { venueId: 'v1', configured: true, stale: false, error: null, daysEvaluated: 10, alertsCreated: 2, alertsSkipped: 1, noticesCreated: 2 },
    { venueId: 'v2', configured: true, stale: false, error: 'OFFLINE', daysEvaluated: 0, alertsCreated: 0, alertsSkipped: 0, noticesCreated: 0 },
  ])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/weather', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    expect(runWeatherSync).not.toHaveBeenCalled()
  })

  it('runs every enabled venue and summarises alerts + failures', async () => {
    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(runWeatherSync).toHaveBeenCalledWith({ force: true })
    expect(body).toMatchObject({ checked: 2, failed: 1, alertsCreated: 2, noticesCreated: 2 })
  })
})
