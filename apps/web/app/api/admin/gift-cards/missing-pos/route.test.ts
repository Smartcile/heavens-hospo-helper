import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import type { GiftCardPosLinkReport, SwiftPosMember } from '@/lib/swiftpos-members'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  loadGiftCardPosLinkReport: vi.fn(),
  createGiftCardsFromSwiftPos: vi.fn(),
  prisma: {
    giftCard: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos-members.server', () => ({
  loadGiftCardPosLinkReport: mocks.loadGiftCardPosLinkReport,
}))
vi.mock('@/lib/gift-cards', () => ({
  createGiftCardsFromSwiftPos: mocks.createGiftCardsFromSwiftPos,
}))

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
      name: 'BEA',
      email: 'bea@example.com',
    },
  }
}

function getReq(path: string) {
  return new NextRequest(`http://localhost${path}`, { method: 'GET' })
}

function postReq(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function member(
  memberNumber: number,
  pointsBalance: number | null,
  overrides: Partial<SwiftPosMember> = {},
): SwiftPosMember {
  return {
    memberNumber,
    membershipType: 4,
    membershipTypeDescription: 'GIFT CARDS',
    membershipGroup: 1,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: 0,
    accountTotalSales: null,
    accountLastSale: null,
    pointsBalance,
    ...overrides,
  }
}

function makeReport(overrides: Partial<GiftCardPosLinkReport> = {}): GiftCardPosLinkReport {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    summary: {
      cards: 0,
      matched: 0,
      unmatched: 0,
      notConnected: 0,
      draft: 0,
      voided: 0,
      expired: 0,
      categoryMismatch: 0,
      statusMismatch: 0,
      ambiguous: 0,
      posMembers: 2,
      posMembersMatched: 0,
      posMembersUnmatched: 2,
      posGiftCardMembers: 2,
      posGiftCardMembersMatched: 0,
      posGiftCardMembersNotInHhh: 2,
      otherPosMembers: 0,
      balanceProvided: true,
      pointsProvided: true,
      balanceFieldPresent: true,
      pointsFieldPresent: true,
    },
    cards: [],
    posGiftCardsNotInHhh: [member(1001, 25), member(1002, null)],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.loadGiftCardPosLinkReport.mockResolvedValue({ ok: true, report: makeReport() })
  mocks.prisma.giftCard.findMany.mockResolvedValue([
    { id: 'old', number: '1002', status: 'ISSUED', deletedAt: new Date() },
  ])
  mocks.createGiftCardsFromSwiftPos.mockResolvedValue({
    created: 1,
    createdCards: [{ id: 'new', memberNumber: 1001, number: '1001', amount: 25 }],
    skipped: [],
  })
})

describe('GET /api/admin/gift-cards/missing-pos (#568 Phase 4)', () => {
  it('requires a session, performance.giftcards.view and an accessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('/api/admin/gift-cards/missing-pos'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(getReq('/api/admin/gift-cards/missing-pos'))).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )

    mocks.guardAccess.mockResolvedValue(null)
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v3']))
    const denied = await GET(getReq('/api/admin/gift-cards/missing-pos?venueId=v2'))
    expect(denied.status).toBe(403)
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('builds the missing preview from the cached report and flags collisions incl. soft-deleted rows', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/missing-pos?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({
      venueId: 'v1',
      force: false,
    })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', number: { in: ['1001', '1002'] } },
      select: { id: true, number: true, status: true, deletedAt: true },
    })
    expect(body).toMatchObject({
      venueId: 'v1',
      venueName: 'VENUE V1',
      state: 'OK',
      summary: { missing: 2, creatable: 1, collisions: 1, posBalance: 1, unknownBalance: 1 },
      rows: [
        {
          memberNumber: 1001,
          number: '1001',
          pointsBalance: 25,
          amount: 25,
          signal: 'POS_BALANCE',
          creatable: true,
          collision: null,
        },
        {
          memberNumber: 1002,
          number: '1002',
          pointsBalance: null,
          amount: 0,
          signal: 'UNKNOWN',
          creatable: false,
          collision: { cardId: 'old', number: '1002', status: 'ISSUED', deleted: true },
        },
      ],
    })
  })

  it('passes refresh=1 through and skips the collision query when there are no missing members', async () => {
    mocks.loadGiftCardPosLinkReport.mockResolvedValue({
      ok: true,
      report: makeReport({ state: 'NOT_CONNECTED', error: 'NOT CONNECTED', posGiftCardsNotInHhh: [] }),
    })
    const res = await GET(getReq('/api/admin/gift-cards/missing-pos?refresh=1'))
    const body = await res.json()
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({
      venueId: 'v1',
      force: true,
    })
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
    expect(body).toMatchObject({
      state: 'NOT_CONNECTED',
      rows: [],
      summary: { missing: 0, creatable: 0, collisions: 0 },
    })
  })
})

describe('POST /api/admin/gift-cards/missing-pos (#568 Phase 4)', () => {
  it('requires performance.giftcards.issue', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v1', { memberNumbers: [1001] }),
    )
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.issue',
    )
    expect(mocks.createGiftCardsFromSwiftPos).not.toHaveBeenCalled()
  })

  it('validates the selection before touching POS or the DB', async () => {
    const empty = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v1', { memberNumbers: [] }),
    )
    expect(empty.status).toBe(400)
    expect((await empty.json()).error).toContain('Select at least one gift card')

    const invalid = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v1', { memberNumbers: ['abc'] }),
    )
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error).toContain('INVALID SWIFT POS MEMBER NUMBER')
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('refuses a single-venue manager naming another venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v2', { memberNumbers: [1001] }),
    )
    expect(res.status).toBe(403)
    expect(mocks.createGiftCardsFromSwiftPos).not.toHaveBeenCalled()
  })

  it('refuses to create when the cached SwiftPOS read is not OK', async () => {
    mocks.loadGiftCardPosLinkReport.mockResolvedValue({
      ok: true,
      report: makeReport({
        state: 'NOT_CONNECTED',
        error: 'SWIFT POS NOT CONNECTED',
        posGiftCardsNotInHhh: [],
      }),
    })
    const res = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v1', { memberNumbers: [1001] }),
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      error: 'SWIFT POS NOT CONNECTED',
      state: 'NOT_CONNECTED',
    })
    expect(mocks.createGiftCardsFromSwiftPos).not.toHaveBeenCalled()
  })

  it('creates the selected missing cards from the cached POS balances and returns the result', async () => {
    const res = await POST(
      postReq('/api/admin/gift-cards/missing-pos?venueId=v1', { memberNumbers: [1001, 1002] }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.createGiftCardsFromSwiftPos).toHaveBeenCalledWith({
      venueId: 'v1',
      memberNumbers: [1001, 1002],
      posBalances: { '1001': 25, '1002': null },
      posState: 'OK',
      posFetchedAt: '2026-12-22T00:00:00.000Z',
      actor: 'BEA',
    })
    expect(body).toEqual({
      success: true,
      created: 1,
      createdCards: [{ id: 'new', memberNumber: 1001, number: '1001', amount: 25 }],
      skipped: [],
    })
  })
})
