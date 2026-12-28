import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveScopedVenueId, requireScopedVenueId, getManagerVenueId, getAccessibleVenueIds } =
  vi.hoisted(() => ({
    prisma: {
      tipsPeriod: { create: vi.fn(), findMany: vi.fn() },
      staff: { findUnique: vi.fn(), findMany: vi.fn() },
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    requireScopedVenueId: vi.fn(),
    getManagerVenueId: vi.fn(),
    getAccessibleVenueIds: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId, requireScopedVenueId, getManagerVenueId, getAccessibleVenueIds  }
})
vi.mock('@/lib/venue-guard.server', () => ({
  venueScopeErrorResponse: (error: string) =>
    ({ status: error === 'VENUE_REQUIRED' ? 400 : 403, json: async () => ({ error }) }) as unknown as Response,
}))

import { GET, POST } from './route'

const jsonReq = (body: unknown, url = 'http://localhost/api/admin/tips') =>
  ({ url, nextUrl: new URL(url), json: async () => body } as unknown as NextRequest)

const created = () => ({
  id: 'p1',
  venueId: 'v1',
  label: 'FEB',
  fromDate: new Date('2026-02-01T00:00:00.000Z'),
  toDate: new Date('2026-02-28T00:00:00.000Z'),
  cashCounts: {},
  posTotal: 0,
  notes: null,
  fullyIssuedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  shares: [
    {
      id: 'r1',
      staffId: 's1',
      name: 'ALEX CHEN',
      hours: 0,
      shareWeight: 1,
      sortOrder: 0,
      status: 'PLANNED',
      approvalNote: null,
      issueNote: null,
      approvedAt: null,
      issuedAt: null,
      deletedAt: null,
      staff: { department: { name: 'KITCHEN' } },
    },
    {
      id: 'r2',
      staffId: null,
      name: 'WALK IN WONDER',
      hours: 0,
      shareWeight: 1,
      sortOrder: 1,
      status: 'PLANNED',
      approvalNote: null,
      issueNote: null,
      approvedAt: null,
      issuedAt: null,
      deletedAt: null,
      staff: null,
    },
  ],
})

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  getManagerVenueId.mockReturnValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  prisma.staff.findMany.mockResolvedValue([
    { id: 's1', firstName: 'ALEX', lastName: 'CHEN' },
    { id: 's2', firstName: 'SAM', lastName: 'WILSON' },
  ])
  prisma.tipsPeriod.create.mockResolvedValue(created())
  prisma.tipsPeriod.findMany.mockResolvedValue([created()])
})

describe('POST /api/admin/tips', () => {
  it('auto-adds every active staff member to a new period', async () => {
    const res = await POST(
      jsonReq({ fromDate: '2026-02-01', toDate: '2026-02-28', venueId: 'v1' }),
    )
    expect(res.status).toBe(201)
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', workProfile: 'OPERATIONAL' }),
      }),
    )
    const data = prisma.tipsPeriod.create.mock.calls[0][0].data
    expect(data.shares.create).toHaveLength(2)
    expect(data.shares.create[0]).toMatchObject({ staffId: 's1', name: 'ALEX CHEN', hours: 0, shareWeight: 1 })
    expect(data.legacyShares).toBeUndefined()
  })

  it('requires both dates', async () => {
    const res = await POST(jsonReq({ fromDate: '2026-02-01', venueId: 'v1' }))
    expect(res.status).toBe(400)
  })

  it('refuses a venue the session cannot use', async () => {
    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await POST(jsonReq({ fromDate: '2026-02-01', toDate: '2026-02-28', venueId: 'v2' }))
    expect(res.status).toBe(403)
    expect(prisma.tipsPeriod.create).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/tips', () => {
  it('locks a manager to their effective venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    getManagerVenueId.mockReturnValue('v1')
    const res = await GET(jsonReq(undefined, 'http://localhost/api/admin/tips?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.tipsPeriod.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('rejects an inaccessible admin venue filter', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(jsonReq(undefined, 'http://localhost/api/admin/tips?venueId=v9'))
    expect(res.status).toBe(403)
  })

  it('joins the staff department and returns each person\u2019s departmentName', async () => {
    const res = await GET(jsonReq(undefined, 'http://localhost/api/admin/tips?venueId=v1'))
    const data = await res.json()

    const include = prisma.tipsPeriod.findMany.mock.calls[0][0].include
    expect(include.shares.include.staff).toEqual({ select: { department: { select: { name: true } } } })

    expect(data[0].shares[0].departmentName).toBe('KITCHEN')
    // A manual person has no staff link → null (the UI renders a dash).
    expect(data[0].shares[1].departmentName).toBeNull()
  })
})
