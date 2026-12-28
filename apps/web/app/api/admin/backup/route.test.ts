import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, buildBackupPayload, exec } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  buildBackupPayload: vi.fn(),
  exec: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/backup.server', () => ({ buildBackupPayload }))
// Legacy archive tooling must never be called again — the image has no pg_dump/tar.
vi.mock('child_process', () => ({ exec }))

import { GET } from './route'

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

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/backup${query}`)
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    payload: {
      version: 1,
      exportedAt: '2026-12-09T00:00:00.000Z',
      data: { Venue: [{ id: 'v1' }], Task: [{ id: 't1' }] },
      ...overrides,
    },
    stats: { tables: 2, rows: 2, files: 0, bytes: 0 },
    failedTables: [],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  buildBackupPayload.mockResolvedValue(payload())
})

describe('GET /api/admin/backup', () => {
  it('requires an admin session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(403)
    expect(buildBackupPayload).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } })
    expect((await GET(get())).status).toBe(403)
    expect(buildBackupPayload).not.toHaveBeenCalled()
  })

  it('returns the canonical JSON export with a .json filename', async () => {
    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('content-disposition')).toMatch(/hospo-ops-backup-\d{4}-\d{2}-\d{2}\.json/)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-backup-failed-tables')).toBeNull()
    expect(body.version).toBe(1)
    expect(typeof body.exportedAt).toBe('string')
    expect(body.data).toEqual({ Venue: [{ id: 'v1' }], Task: [{ id: 't1' }] })
    expect(body).not.toHaveProperty('uploads')
    expect(buildBackupPayload).toHaveBeenCalledWith({ includeUploads: false })
    expect(exec).not.toHaveBeenCalled()
  })

  it('includes recursive uploads as base64 when ?uploads=1', async () => {
    buildBackupPayload.mockResolvedValue(
      payload({
        uploads: {
          'photo.png': 'cG5n',
          'evidence/ftp/claim1/shot.png': 'c2hvdA==',
        },
      }),
    )

    const res = await GET(get('?uploads=1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toMatch(/-with-files\.json/)
    // `uploads` must be the files map, not a collection wrapper.
    expect(body.uploads).toEqual({
      'photo.png': 'cG5n',
      'evidence/ftp/claim1/shot.png': 'c2hvdA==',
    })
    expect(buildBackupPayload).toHaveBeenCalledWith({ includeUploads: true })
    expect(exec).not.toHaveBeenCalled()
  })

  it('reports tables that failed to export without failing the download', async () => {
    buildBackupPayload.mockResolvedValue({
      ...payload({ data: { Venue: [{ id: 'v1' }] } }),
      stats: { tables: 2, rows: 1, files: 0, bytes: 0 },
      failedTables: ['TaskComment', 'WeatherRule'],
    })

    const res = await GET(get())

    expect(res.status).toBe(200)
    expect(res.headers.get('x-backup-failed-tables')).toBe('2')
    expect((await res.json()).data).toEqual({ Venue: [{ id: 'v1' }] })
  })

  it('refuses to return an empty export', async () => {
    buildBackupPayload.mockResolvedValue({
      ...payload({ data: {} }),
      stats: { tables: 0, rows: 0, files: 0, bytes: 0 },
    })

    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toMatch(/EMPTY DATABASE EXPORT/)
  })

  it('refuses an export with tables but zero rows', async () => {
    buildBackupPayload.mockResolvedValue({
      ...payload({ data: {} }),
      stats: { tables: 9, rows: 0, files: 0, bytes: 0 },
    })
    const res = await GET(get())
    expect(res.status).toBe(500)
    expect((await res.json()).error).toMatch(/EMPTY DATABASE EXPORT/)
  })

  it('surfaces a database failure instead of an empty file', async () => {
    buildBackupPayload.mockRejectedValue(new Error('connection refused'))
    const res = await GET(get())
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toContain('BACKUP FAILED')
    expect(body.error).toContain('connection refused')
    expect(exec).not.toHaveBeenCalled()
  })
})
