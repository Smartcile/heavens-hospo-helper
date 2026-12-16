import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { runScheduledBackup } = vi.hoisted(() => ({ runScheduledBackup: vi.fn() }))

vi.mock('@/lib/backup.server', () => ({ runScheduledBackup }))

import { GET } from './route'

function req(authorization?: string) {
  return new NextRequest('http://localhost/api/cron/backup', {
    headers: authorization ? { authorization } : undefined,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'cron-secret'
  runScheduledBackup.mockResolvedValue({ status: 'SKIPPED', reason: 'NOT_DUE' })
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/backup', () => {
  it('requires CRON_SECRET', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('Bearer wrong'))).status).toBe(401)
    expect(runScheduledBackup).not.toHaveBeenCalled()

    delete process.env.CRON_SECRET
    expect((await GET(req('Bearer undefined'))).status).toBe(401)
    expect(runScheduledBackup).not.toHaveBeenCalled()
  })

  it('runs the due check and reports a no-op', async () => {
    const res = await GET(req('Bearer cron-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'SKIPPED', reason: 'NOT_DUE' })
    expect(runScheduledBackup).toHaveBeenCalledTimes(1)
  })

  it('reports a successful archive', async () => {
    runScheduledBackup.mockResolvedValue({
      status: 'OK',
      path: 'backups/backup-2026-12-09-0200.json',
      bytes: 99,
    })
    const res = await GET(req('Bearer cron-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      status: 'OK',
      path: 'backups/backup-2026-12-09-0200.json',
    })
  })

  it('returns 500 for a failed run so an external scheduler can alert', async () => {
    runScheduledBackup.mockResolvedValue({ status: 'FAILED', error: 'EMPTY DATABASE EXPORT' })
    const res = await GET(req('Bearer cron-secret'))
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ status: 'FAILED', error: 'EMPTY DATABASE EXPORT' })
  })
})
