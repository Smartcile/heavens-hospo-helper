import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  searchSwiftPosGiftCardMembers: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos-members.server', () => ({
  searchSwiftPosGiftCardMembers: mocks.searchSwiftPosGiftCardMembers,
}))

import { GET } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(path: string, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined)
}

const MEMBER = {
  memberNumber: 20260009,
  membershipType: 4,
  membershipTypeDescription: 'GIFT CARD',
  membershipGroup: 4,
  membershipGroupDescription: 'GIFT CARDS',
  membershipStatus: 1,
  accountBalance: 50,
  accountTotalSales: 0,
  accountLastSale: null,
  pointsBalance: 10,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.searchSwiftPosGiftCardMembers.mockResolvedValue({
    ok: true,
    members: [MEMBER],
    truncated: false,
    cached: true,
    fetchedAt: '2026-12-21T00:00:00.000Z',
  })
})

describe('GET /api/admin/customer-memberships/gift-cards/pos-link/members', () => {
  it('requires a session (401) before any guard or read', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link/members?q=2026'))
    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.searchSwiftPosGiftCardMembers).not.toHaveBeenCalled()
  })

  it('enforces performance.giftcards.view (403)', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link/members'))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.searchSwiftPosGiftCardMembers).not.toHaveBeenCalled()
  })

  it('refuses an inaccessible venue (403)', async () => {
    const res = await GET(
      request('/api/admin/customer-memberships/gift-cards/pos-link/members?venueId=v3'),
    )
    expect(res.status).toBe(403)
    expect(mocks.searchSwiftPosGiftCardMembers).not.toHaveBeenCalled()
  })

  it('locks a single-venue MANAGER to their active venue even when another venueId is requested', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await GET(
      request(
        '/api/admin/customer-memberships/gift-cards/pos-link/members?venueId=v2&q=2026',
        'admin-active-venue=v1',
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.searchSwiftPosGiftCardMembers).toHaveBeenCalledWith({
      venueId: 'v1',
      query: '2026',
      force: false,
    })
  })

  it('returns the capped member list for the resolved venue and q', async () => {
    const res = await GET(
      request('/api/admin/customer-memberships/gift-cards/pos-link/members?venueId=v2&q=2026'),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.searchSwiftPosGiftCardMembers).toHaveBeenCalledWith({
      venueId: 'v2',
      query: '2026',
      force: false,
    })
    expect(await res.json()).toEqual({
      ok: true,
      members: [MEMBER],
      truncated: false,
      cached: true,
      fetchedAt: '2026-12-21T00:00:00.000Z',
    })
  })

  it('passes refresh=1 as force and maps library errors to their status', async () => {
    await GET(
      request(
        '/api/admin/customer-memberships/gift-cards/pos-link/members?venueId=v1&q=2026&refresh=1',
      ),
    )
    expect(mocks.searchSwiftPosGiftCardMembers).toHaveBeenLastCalledWith({
      venueId: 'v1',
      query: '2026',
      force: true,
    })

    mocks.searchSwiftPosGiftCardMembers.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
    })
    const failed = await GET(
      request('/api/admin/customer-memberships/gift-cards/pos-link/members?venueId=v1'),
    )
    expect(failed.status).toBe(400)
    expect(await failed.json()).toEqual({
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
    })
  })

  it('returns a generic 500 without echoing internals when the search throws', async () => {
    mocks.searchSwiftPosGiftCardMembers.mockRejectedValue(
      new Error('connect failed postgres://user:secret@db/hospo'),
    )
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link/members'))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'COULD NOT LOAD SWIFT POS MEMBERS' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})
