import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, findAccessiblePlanSetup } = vi.hoisted(
  () => ({
    prisma: {
      tableGroup: { findFirst: vi.fn(), update: vi.fn() },
      setupItem: { findMany: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    getAccessibleVenueIds: vi.fn(),
    findAccessiblePlanSetup: vi.fn(),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getAccessibleVenueIds }))
vi.mock('@/lib/floorplan-scope.server', () => ({ findAccessiblePlanSetup }))

import { DELETE, GET, PUT } from './route'
import { staffHasPermission } from '@/lib/permissions'

const params = { params: { id: 'plan-1', setupId: 's1', groupId: 'g1' } }
const getReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s1/groups/g1')
const putReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s1/groups/g1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const GROUP = { id: 'g1', name: 'TABLES', items: [] }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(managerSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  findAccessiblePlanSetup.mockResolvedValue({
    setup: { id: 's1', floorPlanId: 'plan-1', venueId: 'v1' },
  })
  prisma.tableGroup.findFirst.mockResolvedValue(GROUP)
  prisma.tableGroup.update.mockResolvedValue({})
  prisma.setupItem.findMany.mockResolvedValue([
    { id: 't1', tableProfileId: 'p1' },
    { id: 't2', tableProfileId: 'p1' },
  ])
  prisma.setupItem.updateMany.mockResolvedValue({ count: 2 })
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
})

describe('GET .../groups/[groupId] — venue scope (#318)', () => {
  it('refuses the setup venue when the caller lacks the key there', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    findAccessiblePlanSetup.mockResolvedValue({
      setup: { id: 's1', floorPlanId: 'plan-1', venueId: 'v2' },
    })
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await GET(getReq(), params)
    expect(res.status).toBe(403)
    expect(prisma.tableGroup.findFirst).not.toHaveBeenCalled()
  })

  it('403s the layout geometry for a shared-room receiver', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 403, error: 'Forbidden' })

    const res = await GET(getReq(), params)

    expect(res.status).toBe(403)
    expect(prisma.tableGroup.findFirst).not.toHaveBeenCalled()
  })

  it('404s a group that belongs to another setup', async () => {
    prisma.tableGroup.findFirst.mockResolvedValue(null)

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.tableGroup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'g1', setupId: 's1', deletedAt: null },
      }),
    )
  })

  it('returns the group for its own venue', async () => {
    const res = await GET(getReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(GROUP)
  })
})

describe('PUT .../groups/[groupId] — venue scope (#318)', () => {
  it('refuses a foreign layout before writing', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 403, error: 'Forbidden' })

    const res = await PUT(putReq({ name: 'TABLES' }), params)

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.tableGroup.update).not.toHaveBeenCalled()
  })

  it('refuses items that are not placements of the layout', async () => {
    prisma.setupItem.findMany.mockResolvedValue([{ id: 't1', tableProfileId: 'p1' }])

    const res = await PUT(putReq({ itemIds: ['t1', 'foreign'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('updates the group for its own venue', async () => {
    const res = await PUT(putReq({ name: 'BANQUET', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalled()
    expect(prisma.tableGroup.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { name: 'BANQUET' },
    })
  })

  it('accepts furnitureItemId matches in a group update', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: 'f1', tableProfileId: null },
      { id: 't2', furnitureItemId: 'f1', tableProfileId: null },
    ])

    const res = await PUT(putReq({ itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('rejects mixed furniture in a group update', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: 'f1', tableProfileId: null },
      { id: 't2', furnitureItemId: 'f2', tableProfileId: null },
    ])

    const res = await PUT(putReq({ itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects items with no furniture key in a group update', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: null, tableProfileId: null },
      { id: 't2', furnitureItemId: null, tableProfileId: null },
    ])

    const res = await PUT(putReq({ itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('DELETE .../groups/[groupId] — venue scope (#318)', () => {
  it('refuses a foreign layout and deletes nothing', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 403, error: 'Forbidden' })

    const res = await DELETE(getReq(), params)

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.tableGroup.update).not.toHaveBeenCalled()
  })

  it('deletes the group for its own venue', async () => {
    const res = await DELETE(getReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.tableGroup.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
