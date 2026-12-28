import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getServerSession, runBackupNow } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  runBackupNow: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/backup.server', () => ({ runBackupNow }))

import { POST } from './route'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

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
