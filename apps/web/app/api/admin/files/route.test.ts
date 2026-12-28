import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  fileUsages: vi.fn(),
  stat: vi.fn(),
  unlink: vi.fn(),
  mkdir: vi.fn(),
  readdir: vi.fn(),
  prisma: {
    menuItem: { findUnique: vi.fn(), update: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/file-usage', () => ({ fileUsages: mocks.fileUsages }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('fs/promises', () => ({
  readdir: mocks.readdir,
  stat: mocks.stat,
  unlink: mocks.unlink,
  mkdir: mocks.mkdir,
}))
vi.mock('@/lib/storage', () => ({
  storageRootPath: () => '/uploads',
  resolveWithinRoot: (root: string, rel: string) => (rel ? `${root}/${rel}` : root),
  STORAGE_ROOTS: ['media', 'backups'],
}))

import { DELETE } from './route'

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

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }

const deleteReq = (path: string) =>
  new NextRequest(`http://localhost/api/admin/files?root=media&path=${encodeURIComponent(path)}`, {
    method: 'DELETE',
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.stat.mockResolvedValue({ isDirectory: () => false })
  mocks.unlink.mockResolvedValue(undefined)
  mocks.fileUsages.mockResolvedValue([])
})

describe('DELETE /api/admin/files', () => {
  it('requires an ADMIN session', async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } })
    expect((await DELETE(deleteReq('photo.png'))).status).toBe(403)
    expect(mocks.unlink).not.toHaveBeenCalled()
  })

  it('409s a file used by a live supplier certificate and does not unlink it', async () => {
    const usage = {
      kind: 'supplier-certificate',
      label: 'SUPPLIER CERTIFICATE',
      ref: 'ACME FOODS — Food Registration',
      id: 'sc1',
    }
    mocks.fileUsages.mockResolvedValue([usage])
    const res = await DELETE(deleteReq('supplier-certificates/v1/c1/1234-food-registration.pdf'))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      error: 'FILE IS LINKED — REMOVE OR RE-LINK IT FIRST',
      usages: [usage],
    })
    expect(mocks.fileUsages).toHaveBeenCalledWith('1234-food-registration.pdf')
    expect(mocks.unlink).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.update).not.toHaveBeenCalled()
  })

  it('deletes an unlinked file', async () => {
    const res = await DELETE(deleteReq('photo.png'))
    expect(res.status).toBe(200)
    expect(mocks.unlink).toHaveBeenCalledWith('/uploads/photo.png')
  })
})
