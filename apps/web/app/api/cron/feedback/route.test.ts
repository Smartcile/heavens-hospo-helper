import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runFeedbackSyncAll } = vi.hoisted(() => ({ runFeedbackSyncAll: vi.fn() }))

vi.mock('@/lib/feedback-sync.server', () => ({ runFeedbackSyncAll }))

import { GET, POST } from './route'

function req(url = 'http://localhost/api/cron/feedback', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runFeedbackSyncAll.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/feedback', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    delete process.env.CRON_SECRET
    expect((await GET(req(undefined, 'test-secret'))).status).toBe(401)
    expect(runFeedbackSyncAll).not.toHaveBeenCalled()
  })

  it('runs the sync and summarises connector results', async () => {
    runFeedbackSyncAll.mockResolvedValue([
      { connectorId: 'c1', venueId: 'v1', source: 'DISHCULT', status: 'SUCCESS', fetched: 2, created: 1, skipped: 1, warnings: 0 },
      { connectorId: 'c2', venueId: 'v1', source: 'GOOGLE', status: 'SKIPPED', reason: 'NOT DUE' },
      { connectorId: 'c3', venueId: 'v2', source: 'TRIPADVISOR', status: 'ERROR', error: 'HTTP 403 - SOURCE REFUSED THE REQUEST' },
    ])

    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(runFeedbackSyncAll).toHaveBeenCalledWith({ force: false })
    expect(body).toMatchObject({ venues: 2, synced: 1, skipped: 1, failed: 1 })
    expect(body.results).toHaveLength(3)
  })

  it('passes force=1 through', async () => {
    await GET(req('http://localhost/api/cron/feedback?force=1', 'test-secret'))
    expect(runFeedbackSyncAll).toHaveBeenCalledWith({ force: true })
  })

  it('accepts POST with the same secret for schedulers that prefer it', async () => {
    const res = await POST(req(undefined, 'test-secret'))
    expect(res.status).toBe(200)
    expect(runFeedbackSyncAll).toHaveBeenCalledWith({ force: false })
  })
})
