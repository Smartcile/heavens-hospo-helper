import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { section: { findMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

function request(url = 'http://localhost/api/admin/sections', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.section.findMany.mockResolvedValue([])
})

describe('GET /api/admin/sections', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request())
    expect(res.status).toBe(401)
  })

  it('returns the permission guard response unchanged', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(request())
    expect(res.status).toBe(403)
    expect(prisma.section.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read one accessible venue and keeps the department filter', async () => {
    const res = await GET(request('http://localhost/api/admin/sections?venueId=v2&departmentId=d1'))
    expect(res.status).toBe(200)
    expect(prisma.section.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, venueId: 'v2', departmentId: 'd1' }),
      }),
    )
  })

  it('returns every accessible venue when an admin gives no venueId', async () => {
    await GET(request())
    const call = prisma.section.findMany.mock.calls[0][0]
    expect(call.where).toEqual({ deletedAt: null, venueId: { in: ['v1', 'v2'] } })
  })

  it('refuses an admin reading a venue they cannot access', async () => {
    const res = await GET(request('http://localhost/api/admin/sections?venueId=v3'))
    expect(res.status).toBe(403)
    expect(prisma.section.findMany).not.toHaveBeenCalled()
  })

  it('lets a multi-venue manager read a requested accessible venue (#631)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await GET(request('http://localhost/api/admin/sections?venueId=v1', 'admin-active-venue=v2'))
    expect(prisma.section.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null, venueId: 'v1' }) }),
    )
  })
})
