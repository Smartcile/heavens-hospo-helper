import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, findUnique, upsert } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { backupSettings: { findUnique, upsert } } }))

import { GET, PUT } from './route'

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

function put(body: unknown) {
  return new NextRequest('http://localhost/api/admin/backup/settings', {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

const VALID = {
  enabled: true,
  timeOfDay: '02:00',
  includeUploads: true,
  retainCount: 14,
}

const SAVED = {
  enabled: true,
  timeOfDay: '02:00',
  includeUploads: true,
  retainCount: 14,
  lastRunAt: new Date('2026-12-09T02:00:00.000Z'),
  lastStatus: 'OK',
  lastError: null,
  lastWarning: '2 TABLES SKIPPED',
  lastPath: 'backups/backup-2026-12-09-0200.json',
  lastBytes: 1234,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  findUnique.mockResolvedValue(null)
  upsert.mockResolvedValue(SAVED)
  process.env.DEFAULT_TIMEZONE = 'Pacific/Auckland'
})

afterEach(() => {
  delete process.env.DEFAULT_TIMEZONE
})

describe('GET /api/admin/backup/settings', () => {
  it('is admin-only', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(403)

    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v1' } })
    expect((await GET()).status).toBe(403)
    expect(findUnique).not.toHaveBeenCalled()
  })

  it('returns model defaults when no settings row exists', async () => {
    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.settings).toEqual({
      enabled: false,
      timeOfDay: '02:00',
      includeUploads: false,
      retainCount: 7,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      lastWarning: null,
      lastPath: null,
      lastBytes: null,
    })
    expect(body.timezone).toBe('Pacific/Auckland')
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'global' } })
  })

  it('returns the persisted row', async () => {
    findUnique.mockResolvedValue(SAVED)
    const body = await (await GET()).json()
    expect(body.settings).toMatchObject({
      enabled: true,
      includeUploads: true,
      retainCount: 14,
      lastStatus: 'OK',
      lastWarning: '2 TABLES SKIPPED',
    })
  })
})

describe('PUT /api/admin/backup/settings', () => {
  it('is admin-only', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(put(VALID))).status).toBe(403)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('saves the validated settings through upsert', async () => {
    const res = await PUT(put(VALID))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'global' },
        create: expect.objectContaining({
          id: 'global',
          enabled: true,
          timeOfDay: '02:00',
          includeUploads: true,
          retainCount: 14,
        }),
        update: expect.objectContaining({
          enabled: true,
          includeUploads: true,
          retainCount: 14,
          deletedAt: null,
        }),
      }),
    )
    expect(body.settings).toMatchObject({
      enabled: true,
      timeOfDay: '02:00',
      includeUploads: true,
      retainCount: 14,
    })
  })

  it('normalises a single-digit hour and revives a soft-deleted row', async () => {
    await PUT(put({ ...VALID, timeOfDay: '2:05' }))
    const args = upsert.mock.calls[0][0]
    expect(args.create.timeOfDay).toBe('02:05')
    expect(args.update.timeOfDay).toBe('02:05')
    expect(args.update.deletedAt).toBeNull()
  })

  it('rejects a malformed time', async () => {
    const res = await PUT(put({ ...VALID, timeOfDay: '24:00' }))
    expect(res.status).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('rejects a retain count outside 1–90', async () => {
    expect((await PUT(put({ ...VALID, retainCount: 0 }))).status).toBe(400)
    expect((await PUT(put({ ...VALID, retainCount: 91 }))).status).toBe(400)
    expect((await PUT(put({ ...VALID, retainCount: 2.5 }))).status).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('rejects missing booleans', async () => {
    expect((await PUT(put({ timeOfDay: '02:00', retainCount: 7 }))).status).toBe(400)
    expect((await PUT(put({ ...VALID, includeUploads: 'yes' }))).status).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })
})
