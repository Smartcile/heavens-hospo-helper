import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  prisma: {
    giftCardWooPurchase: { findMany: vi.fn() },
    giftCard: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccess: mocks.canAccess,
}))

import { GET } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 's1', role, venueId: homeVenueId, availableVenueIds, name: 'BEA', email: 'bea@example.com' },
  }
}

const getReq = (path: string, cookie?: string) =>
  new NextRequest(`http://localhost${path}`, {
    method: 'GET',
    ...(cookie ? { headers: { cookie } } : {}),
  })

const purchase = {
  id: 'p1',
  venueId: 'v1',
  wooOrderId: '501',
  orderNumber: '501',
  status: 'ISSUED',
  paid: true,
  paidAt: new Date('2026-12-23T00:00:00.000Z'),
  customerName: 'LIAM',
  customerEmail: 'liam@example.com',
  message: 'Enjoy',
  amount: 100,
  refundedTotal: 0,
  currency: 'NZD',
  lines: [],
  warning: null,
  giftCardId: 'c1',
  issuedAt: new Date('2026-12-23T00:00:00.000Z'),
  cancelledAt: null,
  voidedAt: null,
  createdAt: new Date('2026-12-23T00:00:00.000Z'),
  updatedAt: new Date('2026-12-23T00:00:00.000Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccess.mockResolvedValue(true)
  mocks.prisma.giftCardWooPurchase.findMany.mockResolvedValue([purchase])
  mocks.prisma.giftCard.findMany.mockResolvedValue([
    {
      id: 'c1',
      number: '20260001',
      status: 'ISSUED',
      amount: 100,
      redeemedAmount: 0,
      swiftPosPointsBalance: null,
      swiftPosBalanceSyncedAt: null,
      swiftPosMemberNumber: null,
    },
  ])
})

describe('GET /api/admin/gift-cards/purchases', () => {
  it('requires a session and performance.giftcards.view', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq('/api/admin/gift-cards/purchases?venueId=v1'))).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await GET(getReq('/api/admin/gift-cards/purchases?venueId=v1'))
    expect(denied.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.prisma.giftCardWooPurchase.findMany).not.toHaveBeenCalled()
  })

  it('lists the venue-scoped purchases with linked card + derived credit state', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/purchases?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCardWooPurchase.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    })
    const body = await res.json()
    expect(body).toMatchObject({ venueId: 'v1', canIssue: true, canVoid: true })
    expect(body.purchases[0]).toMatchObject({
      id: 'p1',
      orderNumber: '501',
      card: { id: 'c1', number: '20260001' },
      wooCreditState: {
        creditState: 'AWAITING_SWIFT_POS_CREDIT',
        awaitingSwiftPosCredit: true,
        expectedAmount: 100,
      },
    })
  })

  it('filters by status and rejects an invalid status', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/purchases?venueId=v1&status=pending'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCardWooPurchase.findMany.mock.calls[0][0].where).toMatchObject({
      venueId: 'v1',
      status: 'PENDING',
    })
    const bad = await GET(getReq('/api/admin/gift-cards/purchases?venueId=v1&status=nope'))
    expect(bad.status).toBe(400)
  })

  it('locks a single-venue manager to their active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await GET(
      getReq('/api/admin/gift-cards/purchases?venueId=v2', 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCardWooPurchase.findMany.mock.calls[0][0].where.venueId).toBe('v1')
  })
})
