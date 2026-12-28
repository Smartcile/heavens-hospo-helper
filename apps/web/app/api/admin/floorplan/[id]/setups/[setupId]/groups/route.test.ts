import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds, findAccessiblePlanSetup } = vi.hoisted(
  () => ({
    prisma: {
      tableGroup: { findMany: vi.fn(), create: vi.fn() },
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

import { GET, POST } from './route'

const params = { params: { id: 'plan-1', setupId: 's1' } }
const getReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s1/groups')
const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/floorplan/plan-1/setups/s1/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(managerSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  findAccessiblePlanSetup.mockResolvedValue({
    setup: { id: 's1', floorPlanId: 'plan-1', venueId: 'v1' },
  })
  prisma.tableGroup.findMany.mockResolvedValue([{ id: 'g1', name: 'TABLES' }])
  prisma.setupItem.findMany.mockResolvedValue([
    { id: 't1', tableProfileId: 'p1' },
    { id: 't2', tableProfileId: 'p1' },
  ])
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma))
  prisma.tableGroup.create.mockResolvedValue({ id: 'g1' })
  prisma.setupItem.updateMany.mockResolvedValue({ count: 2 })
})

describe('GET .../setups/[setupId]/groups — venue scope (#318)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(findAccessiblePlanSetup).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(findAccessiblePlanSetup).not.toHaveBeenCalled()
  })

  it('403s a shared room’s layout geometry for the receiving venue', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 403, error: 'Forbidden' })

    const res = await GET(getReq(), params)

    expect(res.status).toBe(403)
    expect(findAccessiblePlanSetup).toHaveBeenCalledWith('plan-1', 's1', ['v1'])
    expect(prisma.tableGroup.findMany).not.toHaveBeenCalled()
  })

  it('404s a layout from another plan', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 404, error: 'Setup not found' })

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.tableGroup.findMany).not.toHaveBeenCalled()
  })

  it('returns the groups for its own venue', async () => {
    const res = await GET(getReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ id: 'g1', name: 'TABLES' }])
  })
})

describe('POST .../setups/[setupId]/groups — venue scope (#318)', () => {
  it('refuses a foreign layout before writing', async () => {
    findAccessiblePlanSetup.mockResolvedValue({ status: 403, error: 'Forbidden' })

    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.tableGroup.create).not.toHaveBeenCalled()
  })

  it('creates a group for its own venue', async () => {
    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(201)
    expect(prisma.tableGroup.create).toHaveBeenCalledWith({
      data: { setupId: 's1', name: 'TABLES' },
    })
  })

  it('refuses items that are not placements of the layout', async () => {
    prisma.setupItem.findMany.mockResolvedValue([{ id: 't1', tableProfileId: 'p1' }])

    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 'foreign'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('accepts placements identified by furnitureItemId', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: 'f1', tableProfileId: null },
      { id: 't2', furnitureItemId: 'f1', tableProfileId: null },
    ])

    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(201)
  })

  it('rejects mixed furniture even when tableProfileId is null', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: 'f1', tableProfileId: null },
      { id: 't2', furnitureItemId: 'f2', tableProfileId: null },
    ])

    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.tableGroup.create).not.toHaveBeenCalled()
  })

  it('rejects placements with no furniture key at all', async () => {
    prisma.setupItem.findMany.mockResolvedValue([
      { id: 't1', furnitureItemId: null, tableProfileId: null },
      { id: 't2', furnitureItemId: null, tableProfileId: null },
    ])

    const res = await POST(postReq({ name: 'TABLES', itemIds: ['t1', 't2'] }), params)

    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
