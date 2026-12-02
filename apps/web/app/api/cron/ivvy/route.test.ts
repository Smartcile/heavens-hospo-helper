import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runIvvySyncAll } = vi.hoisted(() => ({ runIvvySyncAll: vi.fn() }))

vi.mock('@/lib/ivvy.server', () => ({ runIvvySyncAll }))

import { GET } from './route'

const SECRET = 'cron-secret'
const OLD = process.env.CRON_SECRET

function get(auth?: string, query = '') {
  const headers: Record<string, string> = {}
  if (auth) headers.authorization = auth
  return new NextRequest(`http://localhost/api/cron/ivvy${query}`, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = SECRET
  runIvvySyncAll.mockResolvedValue([
    { venueId: 'v1', skipped: false, result: { ok: true } },
    { venueId: 'v2', skipped: true },
  ])
})

describe('GET /api/cron/ivvy', () => {
  afterAll(() => {
    if (OLD === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = OLD
  })

  it('requires the CRON_SECRET bearer token', async () => {
    expect((await GET(get())).status).toBe(401)
    expect((await GET(get('Bearer wrong'))).status).toBe(401)
    expect(runIvvySyncAll).not.toHaveBeenCalled()
  })

  it('runs the daily sync once per venue and reports counts', async () => {
    const body = await (await GET(get(`Bearer ${SECRET}`))).json()
    expect(runIvvySyncAll).toHaveBeenCalledWith({ force: false })
    expect(body).toMatchObject({ venues: 2, synced: 1, skipped: 1, failed: 0 })
  })

  it('honours ?force=1', async () => {
    await GET(get(`Bearer ${SECRET}`, '?force=1'))
    expect(runIvvySyncAll).toHaveBeenCalledWith({ force: true })
  })
})
