import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    venue: { findFirst: vi.fn() },
    giftCard: { findMany: vi.fn() },
    customerMembership: { findMany: vi.fn() },
    customerGroup: { findFirst: vi.fn() },
  },
  resolveSwiftPosIdentity: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { GET } from './route'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(path: string, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
  } as unknown as NextRequest
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function venue(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `VENUE ${id.toUpperCase()}`,
    timezone: 'Pacific/Auckland',
    deletedAt: null,
    sharingEnabled: false,
    sharingScopes: null,
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: null,
    swiftPosSalesPullTime: null,
    swiftPosSalesRefreshMinutes: null,
    swiftPosDocketRefreshSeconds: null,
    ...overrides,
  }
}

const CARD_ROW = {
  id: 'gc-1',
  number: '20260001',
  status: 'ISSUED',
  amount: 50,
  redeemedAmount: 0,
  expiresAt: null,
}

const RAW_MEMBER = {
  memberNumber: 20260001,
  firstName: 'Alice',
  surname: 'Secret',
  email: 'alice@example.com',
  mobile: '0211234567',
  homePhone: '095551234',
  address: '1 Private Road',
  membershipType: 3,
  membershipTypeDescription: 'GIFT CARD',
  membershipGroup: 1,
  membershipGroupDescription: 'GIFT CARDS',
  membershipStatus: 1,
  accountBalance: 50,
  accountTotalSales: 0,
  accountLastSale: '2026-12-01T10:00:00',
  pointsBalance: 47.5,
}

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
  build: 'V2.2.2',
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.venue.findFirst.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(where.id === 'v3' ? null : venue(where.id)),
  )
  mocks.prisma.giftCard.findMany.mockResolvedValue([CARD_ROW])
  mocks.prisma.customerMembership.findMany.mockResolvedValue([
    {
      giftCardId: 'gc-1',
      membershipNumber: '20260001',
      memberType: 'GIFT CARD',
      isActive: true,
      source: 'GIFT_CARD',
    },
  ])
  mocks.prisma.customerGroup.findFirst.mockResolvedValue({
    swiftPosTypeActive: 3,
    swiftPosStatusActive: 1,
    swiftPosTypeRemoved: 9,
    swiftPosStatusRemoved: 0,
  })
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  fetchMock = vi.fn(() => Promise.resolve(jsonResponse([RAW_MEMBER])))
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

describe('GET /api/admin/customer-memberships/gift-cards/pos-link guards + venue scope', () => {
  it('requires a session (401) before any guard, DB read or vendor call', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1'))

    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.prisma.venue.findFirst).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('enforces performance.giftcards.view (403) and skips every read', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1'))

    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.prisma.venue.findFirst).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses an ADMIN naming an inaccessible venue (403) without reading or calling SwiftPOS', async () => {
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v3'))

    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.prisma.venue.findFirst).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('locks a single-venue MANAGER to their active venue even when another venueId is requested', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    mocks.prisma.venue.findFirst.mockResolvedValue(venue('v1'))

    const res = await GET(
      request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v2', {
        'admin-active-venue': 'v1',
      }),
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v1', deletedAt: null } }),
    )
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
      }),
    )
    expect((await res.json()).venueId).toBe('v1')
  })

  it('returns the read-only LINKED report for the requested venue with no PII and no outbound write', async () => {
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v2'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toMatchObject({
      venueId: 'v2',
      venueName: 'VENUE V2',
      state: 'OK',
      error: null,
      summary: {
        cards: 1,
        matched: 1,
        unmatched: 0,
        notConnected: 0,
        balanceProvided: true,
        pointsProvided: true,
        posGiftCardMembers: 1,
        posGiftCardMembersMatched: 1,
        posGiftCardMembersNotInHhh: 0,
        otherPosMembers: 0,
      },
    })
    expect(body.posGiftCardsNotInHhh).toEqual([])
    expect(body.cards[0]).toMatchObject({
      number: '20260001',
      linkState: 'LINKED',
      linkedManually: false,
      swiftPosMemberNumber: null,
      member: {
        memberNumber: 20260001,
        accountBalance: 50,
        pointsBalance: 47.5,
      },
    })
    expect(mocks.prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2', deletedAt: null } }),
    )
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit?]
    expect(url).toBe('http://swift-v2:5080/api/members')
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body).toBeUndefined()
    const text = JSON.stringify(body)
    for (const value of ['Alice', 'Secret', 'alice@example.com', '0211234567', '095551234']) {
      expect(text).not.toContain(value)
    }
  })

  it('bypasses the ~60 s cache when ?refresh=1 is passed', async () => {
    const base = '/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1'
    const first = await GET(request(base))
    expect((await first.json()).cached).toBe(false)
    await GET(request(base))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const refreshed = await GET(request(`${base}&refresh=1`))
    expect((await refreshed.json()).cached).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('handles NOT CONNECTED gracefully with per-card NOT CONNECTED rows and no vendor call', async () => {
    mocks.prisma.venue.findFirst.mockResolvedValue(venue('v1', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.state).toBe('NOT_CONNECTED')
    expect(body.error).toContain('SWIFTPOS NOT CONNECTED')
    expect(body.cards[0].linkState).toBe('NOT_CONNECTED')
    expect(body.summary.notConnected).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns a generic 500 without echoing internals when the loader throws', async () => {
    mocks.prisma.venue.findFirst.mockRejectedValue(
      new Error('connect failed postgres://user:secret@db/hospo'),
    )

    const res = await GET(request('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1'))

    expect(res.status).toBe(500)
    expect(res.headers.get('cache-control')).toContain('no-store')
    const body = await res.json()
    expect(body).toEqual({ error: 'COULD NOT LOAD SWIFT POS LINK' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})
