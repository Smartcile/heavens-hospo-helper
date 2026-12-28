import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  customerGroupView,
  validateParkingTypeLink,
  syncCustomerGroupToParking,
} = vi.hoisted(() => ({
  prisma: {
    customerGroup: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  customerGroupView: vi.fn((group: Record<string, unknown>) => ({
    id: group.id,
    name: group.name,
    areas: Array.isArray(group.areas)
      ? (group.areas as { area: string }[]).map((a) => a.area)
      : [],
  })),
  validateParkingTypeLink: vi.fn(),
  syncCustomerGroupToParking: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/customer-groups.server', () => ({
  customerGroupInclude: {},
  customerGroupView,
  validateParkingTypeLink,
}))
vi.mock('@/lib/customer-group-parking.server', () => ({ syncCustomerGroupToParking }))

import { GET, POST } from './route'

const getReq = (url = 'http://localhost/api/admin/customer-groups') =>
  ({ nextUrl: new URL(url) } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest)

const group = {
  id: 'g1',
  venueId: 'v1',
  name: 'RAYC MEMBERS',
  slug: 'rayc-members',
  kind: 'MEMBER_DATABASE',
  areas: [{ area: 'CUSTOMERS' }, { area: 'BOOKINGS' }],
  _count: { memberships: 3 },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.customerGroup.findMany.mockResolvedValue([group])
  prisma.customerGroup.findFirst.mockResolvedValue(null)
  prisma.customerGroup.create.mockResolvedValue(group)
  validateParkingTypeLink.mockResolvedValue({ ok: true })
  syncCustomerGroupToParking.mockResolvedValue({
    linked: false,
    parkingTypeId: null,
    synced: 0,
    deactivated: 0,
    skipped: 0,
  })
})

describe('GET /api/admin/customer-groups', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('returns the guard response unchanged', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
  })

  it('lists the venue databases', async () => {
    const res = await GET(getReq())
    const body = await res.json()
    expect(body.groups[0].name).toBe('RAYC MEMBERS')
    expect(prisma.customerGroup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1', deletedAt: null }) }),
    )
  })
})

describe('POST /api/admin/customer-groups', () => {
  it('creates a database with its areas', async () => {
    const res = await POST(postReq({ name: 'Yacht Club', areas: ['CUSTOMERS', 'PARKING'] }))
    expect(res.status).toBe(201)
    expect(prisma.customerGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          name: 'YACHT CLUB',
          slug: 'yacht-club',
        }),
      }),
    )
  })

  it('persists an explicit SwiftPOS group code scope on create', async () => {
    const res = await POST(
      postReq({ name: 'Gift Cards', kind: 'GIFT_CARD', swiftPosGroupCode: 0 }),
    )
    expect(res.status).toBe(201)
    expect(prisma.customerGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ swiftPosGroupCode: 0 }),
      }),
    )
  })

  it('links a parking type and syncs the group into it', async () => {
    const res = await POST(postReq({ name: 'Yacht Club', parkingTypeId: 'p1' }))
    expect(res.status).toBe(201)
    expect(validateParkingTypeLink).toHaveBeenCalledWith('v1', 'p1')
    expect(prisma.customerGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ parkingTypeId: 'p1' }),
      }),
    )
    expect(syncCustomerGroupToParking).toHaveBeenCalledWith('v1', 'g1')
  })

  it('rejects a blank name', async () => {
    const res = await POST(postReq({ name: ' ' }))
    expect(res.status).toBe(422)
  })

  it('rejects a duplicate slug', async () => {
    prisma.customerGroup.findFirst.mockResolvedValue({ id: 'g1', deletedAt: null })
    const res = await POST(postReq({ name: 'Yacht Club' }))
    expect(res.status).toBe(409)
  })
})
