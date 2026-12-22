import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runScheduledGiftCardActivitySync } = vi.hoisted(() => ({
  runScheduledGiftCardActivitySync: vi.fn(),
}))

vi.mock('@/lib/gift-card-pos-sync.server', () => ({ runScheduledGiftCardActivitySync }))

import { GET, POST } from './route'

function req(url = 'http://localhost/api/cron/swiftpos-gift-cards', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runScheduledGiftCardActivitySync.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('/api/cron/swiftpos-gift-cards (#595)', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    expect(runScheduledGiftCardActivitySync).not.toHaveBeenCalled()
  })

  it('runs the scheduled sync and summarises venue results', async () => {
    runScheduledGiftCardActivitySync.mockResolvedValue([
      { venueId: 'v1', status: 'COMPLETE' },
      { venueId: 'v2', status: 'PARTIAL' },
      { venueId: 'v3', status: 'FAILED', error: 'DOWN' },
      { venueId: 'v4', status: 'ERROR', error: 'DB' },
      { venueId: 'v5', status: 'SKIPPED', reason: 'NOT DUE YET' },
    ])

    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(runScheduledGiftCardActivitySync).toHaveBeenCalledWith({ force: false })
    expect(body).toMatchObject({
      venues: 5,
      complete: 1,
      partial: 1,
      failed: 2,
      skipped: 1,
    })
    expect(body.results).toHaveLength(5)
  })

  it('passes force=1 through and accepts POST', async () => {
    await GET(req('http://localhost/api/cron/swiftpos-gift-cards?force=1', 'test-secret'))
    expect(runScheduledGiftCardActivitySync).toHaveBeenLastCalledWith({ force: true })

    const res = await POST(req(undefined, 'test-secret'))
    expect(res.status).toBe(200)
    expect(runScheduledGiftCardActivitySync).toHaveBeenLastCalledWith({ force: false })
  })
})
