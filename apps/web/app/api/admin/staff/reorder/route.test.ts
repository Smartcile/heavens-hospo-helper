import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, getManagerVenueId, staffShareSourceVenueIds, staffVenueAccessWhere } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
  getManagerVenueId: vi.fn(),
  staffShareSourceVenueIds: vi.fn(async () => [] as string[]),
  staffVenueAccessWhere: vi.fn(() => ({ venueId: { in: ['v1'] } })),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getAccessibleVenueIds, getManagerVenueId }))
vi.mock('@/lib/staff-venues.server', () => ({ staffShareSourceVenueIds, staffVenueAccessWhere }))

import { POST } from './route'

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/staff/reorder', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
  getManagerVenueId.mockReturnValue(null)
  staffShareSourceVenueIds.mockResolvedValue([])
  staffVenueAccessWhere.mockReturnValue({ venueId: { in: ['v1'] } })
  prisma.staff.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
  prisma.staff.update.mockImplementation(({ where, data }: { where: { id: string }; data: { sortOrder: number } }) =>
    Promise.resolve({ id: where.id, sortOrder: data.sortOrder }))
  prisma.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops))
})

describe('POST /api/admin/staff/reorder (#452)', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(post({ order: ['s1'] }))
    expect(res.status).toBe(401)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('requires the team.staff.edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(post({ order: ['s1'] }))
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staff.edit')
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('400s on an empty or malformed order', async () => {
    expect((await POST(post({ order: [] }))).status).toBe(400)
    expect((await POST(post({ order: 'nope' }))).status).toBe(400)
    expect((await POST(post({}))).status).toBe(400)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('writes sequential sortOrder values in one transaction', async () => {
    prisma.staff.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }, { id: 's3' }])
    const res = await POST(post({ venueId: 'v2', order: ['s2', 's1', 's3'] }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v2'], [])
    expect(prisma.staff.update).toHaveBeenCalledTimes(3)
    expect(prisma.staff.update).toHaveBeenNthCalledWith(1, { where: { id: 's2' }, data: { sortOrder: 0 } })
    expect(prisma.staff.update).toHaveBeenNthCalledWith(2, { where: { id: 's1' }, data: { sortOrder: 1 } })
    expect(prisma.staff.update).toHaveBeenNthCalledWith(3, { where: { id: 's3' }, data: { sortOrder: 2 } })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('locks a manager to their active venue and ignores foreign or stale ids', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    getManagerVenueId.mockReturnValue('v1')
    prisma.staff.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
    const res = await POST(post({ venueId: 'v9', order: ['s2', 'foreign', 's1'] }))
    expect(res.status).toBe(200)
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
    expect(prisma.staff.findMany).toHaveBeenCalledWith({
      where: { deletedAt: null, venueId: { in: ['v1'] } },
      select: { id: true },
    })
    expect(prisma.staff.update).toHaveBeenCalledTimes(2)
    expect(prisma.staff.update).toHaveBeenNthCalledWith(1, { where: { id: 's2' }, data: { sortOrder: 0 } })
    expect(prisma.staff.update).toHaveBeenNthCalledWith(2, { where: { id: 's1' }, data: { sortOrder: 1 } })
  })

  it('dedupes repeated ids and assigns compact indices to the written ids', async () => {
    prisma.staff.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }])
    const res = await POST(post({ order: ['s2', 's2', 'ghost', 's1'] }))
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledTimes(2)
    expect(prisma.staff.update).toHaveBeenNthCalledWith(1, { where: { id: 's2' }, data: { sortOrder: 0 } })
    expect(prisma.staff.update).toHaveBeenNthCalledWith(2, { where: { id: 's1' }, data: { sortOrder: 1 } })
  })

  it('refuses an admin naming a venue they cannot access', async () => {
    const res = await POST(post({ venueId: 'v9', order: ['s1'] }))
    expect(res.status).toBe(403)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('scopes an admin without a venueId to every accessible venue', async () => {
    const res = await POST(post({ order: ['s1'] }))
    expect(res.status).toBe(200)
    expect(staffVenueAccessWhere).toHaveBeenCalledWith(['v1', 'v2'], [])
  })

  it('skips the transaction when every id is out of scope', async () => {
    prisma.staff.findMany.mockResolvedValue([])
    const res = await POST(post({ order: ['ghost'] }))
    expect(res.status).toBe(200)
    expect(prisma.staff.update).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
