import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runSwiftPosStaffSyncAll } = vi.hoisted(() => ({
  runSwiftPosStaffSyncAll: vi.fn(),
}))

vi.mock('@/lib/swiftpos-staff.server', () => ({ runSwiftPosStaffSyncAll }))

import { GET, POST } from './route'

function req(url = 'http://localhost/api/cron/swiftpos-staff', token?: string) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return new NextRequest(url, { headers })
}

const OK_RESULT = {
  venueId: 'v1',
  status: 'OK' as const,
  httpStatus: 200 as const,
  venueName: 'VENUE',
  baseUrl: 'http://swift:5080',
  run: {
    id: 'r1',
    source: 'CRON',
    status: 'OK',
    actorId: null,
    clerkCount: 3,
    newCount: 1,
    renamedCount: 0,
    missingCount: 0,
    error: null,
    changes: null,
    startedAt: '2026-12-15T18:00:00.000Z',
    finishedAt: '2026-12-15T18:00:01.000Z',
  },
  clerks: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  runSwiftPosStaffSyncAll.mockResolvedValue([])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/swiftpos-staff', () => {
  it('rejects a missing or wrong token', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req(undefined, 'wrong'))).status).toBe(401)
    expect(runSwiftPosStaffSyncAll).not.toHaveBeenCalled()
  })

  it('runs the sync and summarises ok/failed/skipped venues', async () => {
    runSwiftPosStaffSyncAll.mockResolvedValue([
      { venueId: 'v1', result: OK_RESULT },
      {
        venueId: 'v2',
        result: { venueId: 'v2', status: 'SKIPPED', httpStatus: 200, venueName: 'B', reason: 'ALREADY RAN TODAY' },
      },
      { venueId: 'v3', error: 'DATABASE DOWN' },
    ])

    const res = await GET(req(undefined, 'test-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(runSwiftPosStaffSyncAll).toHaveBeenCalledWith({ force: false })
    expect(body).toMatchObject({ venues: 3, synced: 1, failed: 1, skipped: 1 })
  })

  it('passes force=1 through', async () => {
    await GET(req('http://localhost/api/cron/swiftpos-staff?force=1', 'test-secret'))
    expect(runSwiftPosStaffSyncAll).toHaveBeenCalledWith({ force: true })
  })

  it('accepts POST with the same secret for schedulers that prefer it', async () => {
    const res = await POST(req(undefined, 'test-secret'))
    expect(res.status).toBe(200)
    expect(runSwiftPosStaffSyncAll).toHaveBeenCalledWith({ force: false })
  })
})
