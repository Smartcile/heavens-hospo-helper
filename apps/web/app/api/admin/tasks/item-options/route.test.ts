import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { inventoryItem: { findMany: vi.fn() } },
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

const request = (venueId = 'v1') =>
  new NextRequest(`http://localhost/api/admin/tasks/item-options?venueId=${venueId}`)

describe('/api/admin/tasks/item-options', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    prisma.inventoryItem.findMany.mockResolvedValue([])
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)

    const res = await GET(request())

    expect(res.status).toBe(401)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('requires the tasks view grant', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))

    const res = await GET(request())

    expect(res.status).toBe(403)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('locks a manager to their own venue and only returns active items', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'MANAGER', venueId: 'v-manager' } })

    const res = await GET(request('v-other'))

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v-manager', deletedAt: null, isActive: true },
      }),
    )
  })

  it('uses the requested venue for a multi-venue admin and excludes deleted locations', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'st1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(request('v2'))

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', deletedAt: null, isActive: true },
        select: expect.objectContaining({
          storageLocations: expect.objectContaining({ where: { deletedAt: null } }),
        }),
      }),
    )
  })
})
