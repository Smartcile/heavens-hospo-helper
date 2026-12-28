import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, listMemberships, createMembership, membershipView } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    listMemberships: vi.fn(),
    createMembership: vi.fn(),
    membershipView: vi.fn((row: Record<string, unknown>) => ({ id: row.id, membershipNumber: row.membershipNumber })),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/customer-memberships.server', () => ({
  listMemberships,
  createMembership,
  membershipView,
}))

import { GET, POST } from './route'

const getReq = (url = 'http://localhost/api/admin/customer-memberships') =>
  ({ url, nextUrl: new URL(url) } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listMemberships.mockResolvedValue([{ id: 'm1', membershipNumber: '101' }])
  createMembership.mockResolvedValue({ id: 'm2', membershipNumber: '102' })
})

describe('GET /api/admin/customer-memberships', () => {
  it('passes the venue, group, search and status filters', async () => {
    const res = await GET(
      getReq('http://localhost/api/admin/customer-memberships?groupId=g1&search=smith&status=inactive'),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.memberships[0].membershipNumber).toBe('101')
    expect(listMemberships).toHaveBeenCalledWith({
      venueId: 'v1',
      groupId: 'g1',
      search: 'smith',
      status: 'inactive',
    })
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })
})

describe('POST /api/admin/customer-memberships', () => {
  it('creates a manual member', async () => {
    const res = await POST(postReq({ groupId: 'g1', membershipNumber: '102', firstName: 'Jane', lastName: 'Smith' }))
    expect(res.status).toBe(201)
    expect(createMembership).toHaveBeenCalledWith(
      'v1',
      expect.objectContaining({ groupId: 'g1', membershipNumber: '102' }),
    )
  })

  it('requires a group and number', async () => {
    const res = await POST(postReq({ groupId: 'g1' }))
    expect(res.status).toBe(422)
  })
})
