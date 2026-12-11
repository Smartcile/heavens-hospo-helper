import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getServerSession, runBackupNow } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  runBackupNow: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/backup.server', () => ({ runBackupNow }))

import { POST } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  runBackupNow.mockResolvedValue({
    status: 'OK',
    path: 'backups/backup-2026-12-09-0200.json',
    bytes: 1234,
    warning: null,
    pruned: [],
    failedTables: [],
  })
})

describe('POST /api/admin/backup/run', () => {
  it('is admin-only and runs nothing for a manager', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST()).status).toBe(403)

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } })
    expect((await POST()).status).toBe(403)
    expect(runBackupNow).not.toHaveBeenCalled()
  })

  it('returns 409 while a run is in progress', async () => {
    runBackupNow.mockResolvedValue({ status: 'BUSY' })
    const res = await POST()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('BACKUP ALREADY RUNNING')
  })

  it('surfaces a failed run as 500 with the sanitised error', async () => {
    runBackupNow.mockResolvedValue({ status: 'FAILED', error: 'ENOSPC: no space left on device' })
    const res = await POST()
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({
      status: 'FAILED',
      error: 'ENOSPC: no space left on device',
    })
  })

  it('returns the archive path and size on success', async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      status: 'OK',
      path: 'backups/backup-2026-12-09-0200.json',
      bytes: 1234,
      warning: null,
      pruned: [],
      failedTables: [],
    })
  })

  it('returns the partial-export warning from a successful run', async () => {
    runBackupNow.mockResolvedValue({
      status: 'OK',
      path: 'backups/backup-2026-12-09-0200.json',
      bytes: 1234,
      warning: '2 TABLES SKIPPED',
      failedTables: ['TaskComment', 'WeatherRule'],
      pruned: [],
    })

    const res = await POST()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      status: 'OK',
      warning: '2 TABLES SKIPPED',
      failedTables: ['TaskComment', 'WeatherRule'],
    })
  })
})
