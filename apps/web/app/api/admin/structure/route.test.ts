import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    task: { findMany: vi.fn() },
    guide: { findMany: vi.fn() },
    section: { findMany: vi.fn() },
    staffSection: { findMany: vi.fn() },
    floorPlanElement: { findMany: vi.fn() },
    departmentLink: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    checklist: { findMany: vi.fn() },
  },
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

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'ONE', departments: [] }])
  for (const model of Object.values(prisma)) {
    if ('findMany' in model && model !== prisma.venue) model.findMany.mockResolvedValue([])
  }
})

describe('GET /api/admin/structure (#421)', () => {
  it('only includes OPERATIONAL staff nodes', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/structure'))
    expect(res.status).toBe(200)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, workProfile: 'OPERATIONAL' }),
      }),
    )
  })
})
