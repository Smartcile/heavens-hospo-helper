import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, canAccess, getManagerVenueId } = vi.hoisted(() => ({
  prisma: {
    position: { findMany: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  canAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId  }
})

import { POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/positions/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN)
  canAccess.mockResolvedValue(false)
  getManagerVenueId.mockReturnValue(null)
  prisma.position.findMany.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }])
  prisma.position.update.mockImplementation(({ where, data }: { where: { id: string }; data: { sortOrder: number } }) =>
    Promise.resolve({ id: where.id, sortOrder: data.sortOrder }))
  prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops))
})

describe('POST /api/admin/positions/reorder (#632)', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(post({ venueId: 'v1', order: ['p1'] }))
    expect(res.status).toBe(401)
    expect(prisma.position.findMany).not.toHaveBeenCalled()
  })

  it('refuses reordering a venue where the caller lacks every reorder key', async () => {
    canAccess.mockResolvedValue(true)
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await POST(post({ venueId: 'v2', order: ['p1'] }))
    expect(res.status).toBe(403)
    expect(prisma.position.findMany).not.toHaveBeenCalled()
  })

  it('forbids a manager who has none of the reorder grants', async () => {
    const res = await POST(post({ venueId: 'v1', order: ['p1'] }))
    expect(res.status).toBe(403)
    expect(prisma.position.findMany).not.toHaveBeenCalled()
  })

  it('accepts the team.staff.edit grant so the Staff tab can drag groups (#632)', async () => {
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key === 'team.staff.edit')

    const res = await POST(post({ venueId: 'v1', order: ['p2', 'p1'] }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(canAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staff.edit')
    expect(prisma.position.update).toHaveBeenNthCalledWith(1, { where: { id: 'p2' }, data: { sortOrder: 0 } })
    expect(prisma.position.update).toHaveBeenNthCalledWith(2, { where: { id: 'p1' }, data: { sortOrder: 1 } })
  })

  it('still accepts the existing availability grant', async () => {
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key === 'team.availability.edit')

    const res = await POST(post({ venueId: 'v1', order: ['p1', 'p2'] }))

    expect(res.status).toBe(200)
    expect(prisma.position.update).toHaveBeenCalledTimes(2)
  })

  it('400s on a missing order', async () => {
    canAccess.mockResolvedValue(true)
    const res = await POST(post({ venueId: 'v1', order: [] }))
    expect(res.status).toBe(400)
    expect(prisma.position.update).not.toHaveBeenCalled()
  })
})
