import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runScheduledSalesPulls } = vi.hoisted(() => ({
  runScheduledSalesPulls: vi.fn(),
}))

vi.mock('@/lib/swiftpos-sales-pull.server', () => ({ runScheduledSalesPulls }))

import { GET, POST } from './route'

function req(url = 'http://localhost/api/cron/swiftpos-sales', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runScheduledSalesPulls.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/swiftpos-sales', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    expect(runScheduledSalesPulls).not.toHaveBeenCalled()
  })

  it('runs the scheduled pull and summarises venue results', async () => {
    runScheduledSalesPulls.mockResolvedValue([
      { venueId: 'v1', status: 'COMPLETE', tradingDay: '2026-12-15' },
      { venueId: 'v2', status: 'PARTIAL', tradingDay: '2026-12-15' },
      { venueId: 'v3', status: 'FAILED', tradingDay: '2026-12-15', error: 'DOWN' },
      { venueId: 'v4', status: 'ERROR', tradingDay: null, error: 'DB' },
      { venueId: 'v5', status: 'SKIPPED', tradingDay: null, reason: 'NOT DUE YET' },
    ])

    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(runScheduledSalesPulls).toHaveBeenCalledWith({ force: false })
    expect(body).toMatchObject({
      venues: 5,
      complete: 1,
      partial: 1,
      failed: 2,
      skipped: 1,
    })
    expect(body.results).toHaveLength(5)
  })

  it('passes force=1 through', async () => {
    await GET(req('http://localhost/api/cron/swiftpos-sales?force=1', 'test-secret'))
    expect(runScheduledSalesPulls).toHaveBeenCalledWith({ force: true })
  })

  it('accepts POST with the same secret for schedulers that prefer it', async () => {
    const res = await POST(req(undefined, 'test-secret'))
    expect(res.status).toBe(200)
    expect(runScheduledSalesPulls).toHaveBeenCalledWith({ force: false })
  })
})
