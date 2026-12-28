import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, areaScopeWhereForVenue } = vi.hoisted(() => ({
  prisma: { floorPlanSetup: { findMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  areaScopeWhereForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-sharing.server', () => ({ areaScopeWhereForVenue }))

import { GET } from './route'

function request(url: string) {
  return new NextRequest(url)
}

const AREA_SCOPE = {
  OR: [{ venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } }],
}

const OWN_SETUP = {
  id: 's1',
  name: 'DEFAULT',
  roomName: 'RESTAURANT',
  areaId: 'a1',
  guestCapacity: 80,
  setupStyle: 'SIT DOWN',
  imageUrls: ['/uploads/room.jpg'],
  floorPlan: { id: 'fp1', name: 'MAIN PLAN', slug: 'main', venueId: 'v1' },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  areaScopeWhereForVenue.mockResolvedValue(AREA_SCOPE)
  prisma.floorPlanSetup.findMany.mockResolvedValue([OWN_SETUP])
})

describe('GET /api/admin/floorplan-setups — layout scope (#318)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request('http://localhost/api/admin/floorplan-setups?venueId=v1'))
    expect(res.status).toBe(401)
    expect(prisma.floorPlanSetup.findMany).not.toHaveBeenCalled()
  })

  it('requires a venue for an ADMIN', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(request('http://localhost/api/admin/floorplan-setups'))
    expect(res.status).toBe(400)
    expect(prisma.floorPlanSetup.findMany).not.toHaveBeenCalled()
  })

  it('lists own-plan layouts plus layouts on a room shared into the venue', async () => {
    const res = await GET(request('http://localhost/api/admin/floorplan-setups?venueId=v1'))

    expect(res.status).toBe(200)
    expect(areaScopeWhereForVenue).toHaveBeenCalledWith('v1')
    expect(prisma.floorPlanSetup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          floorPlan: { deletedAt: null },
          OR: [
            { floorPlan: { venueId: 'v1' } },
            { area: { deletedAt: null, ...AREA_SCOPE } },
          ],
        },
      }),
    )
    expect(await res.json()).toEqual([
      {
        id: 's1',
        name: 'DEFAULT',
        roomName: 'RESTAURANT',
        areaId: 'a1',
        guestCapacity: 80,
        setupStyle: 'SIT DOWN',
        imageUrls: ['/uploads/room.jpg'],
        floorPlan: { id: 'fp1', name: 'MAIN PLAN', slug: 'main' },
        isOwner: true,
      },
    ])
  })

  it('hides the owner room-setup photos from a receiving venue (#353)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })

    const body = await (
      await GET(request('http://localhost/api/admin/floorplan-setups?venueId=v2'))
    ).json()
    expect(body[0]).toMatchObject({ id: 's1', areaId: 'a1', imageUrls: [], isOwner: false })
    // The room stays usable: name/pax/style and the plan label are kept.
    expect(body[0]).toMatchObject({
      roomName: 'RESTAURANT',
      guestCapacity: 80,
      setupStyle: 'SIT DOWN',
      floorPlan: { id: 'fp1', name: 'MAIN PLAN', slug: 'main' },
    })
  })

  it('keeps photos on a receiving venue setup that names a shared room', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      {
        ...OWN_SETUP,
        id: 's2',
        areaId: 'shared-from-v1',
        floorPlan: { id: 'fp2', name: 'OWN PLAN', slug: 'own', venueId: 'v2' },
      },
    ])

    const body = await (
      await GET(request('http://localhost/api/admin/floorplan-setups?venueId=v2'))
    ).json()
    expect(body[0].imageUrls).toEqual(['/uploads/room.jpg'])
    expect(body[0].isOwner).toBe(true)
  })

  it('binds a MANAGER to their own venue regardless of the query', async () => {
    await GET(request('http://localhost/api/admin/floorplan-setups?venueId=v2'))

    expect(areaScopeWhereForVenue).toHaveBeenCalledWith('v1')
  })
})
