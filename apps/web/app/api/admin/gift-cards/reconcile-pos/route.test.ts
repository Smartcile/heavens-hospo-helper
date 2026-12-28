import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import type {
  GiftCardPosLinkReport,
  GiftCardPosLinkRow,
  SwiftPosMember,
} from '@/lib/swiftpos-members'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  loadGiftCardPosLinkReport: vi.fn(),
  currentVenueYear: vi.fn(),
  normaliseReconcileCardIds: vi.fn(),
  reconcileGiftCardsWithSwiftPos: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos-members.server', () => ({
  loadGiftCardPosLinkReport: mocks.loadGiftCardPosLinkReport,
}))
vi.mock('@/lib/gift-cards', () => ({
  currentVenueYear: mocks.currentVenueYear,
  normaliseReconcileCardIds: mocks.normaliseReconcileCardIds,
  reconcileGiftCardsWithSwiftPos: mocks.reconcileGiftCardsWithSwiftPos,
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

function getReq(path: string, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'GET',
    ...(cookie ? { headers: { cookie } } : {}),
  })
}

function postReq(path: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

function member(memberNumber: number, pointsBalance: number | null): SwiftPosMember {
  return {
    memberNumber,
    membershipType: 4,
    membershipTypeDescription: 'GIFT CARD',
    membershipGroup: 1,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: 0,
    accountTotalSales: null,
    accountLastSale: null,
    pointsBalance,
  }
}

function cardRow(
  cardId: string,
  number: string,
  options: {
    status?: string
    linkState?: GiftCardPosLinkRow['linkState']
    pointsBalance?: number | null
  } = {},
): GiftCardPosLinkRow {
  const { status = 'DRAFT', linkState = 'LINKED', pointsBalance = 0 } = options
  return {
    cardId,
    number,
    status,
    amount: 0,
    redeemedAmount: 0,
    expiresAt: null,
    linkState,
    member: linkState === 'LINKED' ? member(Number(number), pointsBalance) : null,
    category: null,
    categoryMismatch: false,
    statusMismatch: false,
    membershipNumberMismatch: false,
    ambiguous: false,
    swiftPosMemberNumber: null,
    linkedManually: false,
    expectedType: null,
    expectedStatus: null,
    expectedBasis: null,
  }
}

function makeReport(
  cards: GiftCardPosLinkRow[],
  overrides: Partial<GiftCardPosLinkReport> = {},
): GiftCardPosLinkReport {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    summary: {
      cards: cards.length,
      matched: cards.filter((c) => c.linkState === 'LINKED').length,
      unmatched: cards.filter((c) => c.linkState === 'NOT_IN_SWIFT_POS').length,
      notConnected: cards.filter((c) => c.linkState === 'NOT_CONNECTED').length,
      draft: cards.filter((c) => c.status === 'DRAFT').length,
      voided: 0,
      expired: 0,
      categoryMismatch: 0,
      statusMismatch: 0,
      ambiguous: 0,
      posMembers: 0,
      posMembersMatched: 0,
      posMembersUnmatched: 0,
      posGiftCardMembers: 0,
      posGiftCardMembersMatched: 0,
      posGiftCardMembersNotInHhh: 0,
      otherPosMembers: 0,
      balanceProvided: false,
      pointsProvided: true,
      balanceFieldPresent: false,
      pointsFieldPresent: true,
    },
    cards,
    posGiftCardsNotInHhh: [],
    ...overrides,
  }
}

const DEFAULT_CARDS = [
  cardRow('c1', '20260001', { pointsBalance: 50 }),
  cardRow('c2', '20260002', { pointsBalance: 0 }),
  cardRow('c3', '20260003', { pointsBalance: null }),
  cardRow('c4', '20260004', { status: 'ISSUED', pointsBalance: 100 }),
  cardRow('c7', '20270001', { pointsBalance: 10 }),
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.currentVenueYear.mockResolvedValue(2026)
  mocks.normaliseReconcileCardIds.mockImplementation((cardIds: unknown) => {
    if (!Array.isArray(cardIds) || cardIds.length === 0) {
      throw new Error('Select at least one gift card')
    }
    return cardIds.filter((id): id is string => typeof id === 'string')
  })
  mocks.loadGiftCardPosLinkReport.mockResolvedValue({
    ok: true,
    report: makeReport(DEFAULT_CARDS),
  })
  mocks.reconcileGiftCardsWithSwiftPos.mockResolvedValue({
    reconciled: 1,
    reconciledIds: ['c1'],
    skipped: [],
  })
})

describe('GET /api/admin/gift-cards/reconcile-pos', () => {
  it('requires a session (401) before guard, venue read or loader', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.currentVenueYear).not.toHaveBeenCalled()
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('enforces performance.giftcards.view (403)', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('refuses an ADMIN naming an inaccessible venue (403)', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v3'))
    expect(res.status).toBe(403)
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('locks a single-venue MANAGER to the validated active-venue cookie', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await GET(
      getReq('/api/admin/gift-cards/reconcile-pos?venueId=v2', 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(200)
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({
      venueId: 'v1',
      force: false,
    })
    expect(mocks.currentVenueYear).toHaveBeenCalledWith('v1')
  })

  it('defaults to the current year series (2027 untouched) and preselects only pointsBalance > 0', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({
      venueId: 'v1',
      force: false,
    })
    expect(body).toMatchObject({
      venueId: 'v1',
      venueName: 'VENUE V1',
      state: 'OK',
      currentYear: 2026,
      year: 2026,
      allYears: false,
    })
    expect(body.rows.map((r: { number: string }) => r.number)).toEqual([
      '20260001',
      '20260002',
      '20260003',
    ])
    expect(body.rows.find((r: { number: string }) => r.number === '20260001')).toMatchObject({
      signal: 'POS_BALANCE',
      pointsBalance: 50,
      preselected: true,
      amount: 50,
    })
    expect(body.rows.find((r: { number: string }) => r.number === '20260002')).toMatchObject({
      signal: 'AMBIGUOUS_ZERO',
      preselected: false,
      amount: 0,
    })
    expect(body.rows.find((r: { number: string }) => r.number === '20260003')).toMatchObject({
      signal: 'UNKNOWN',
      preselected: false,
    })
    expect(body.rows.some((r: { number: string }) => r.number === '20270001')).toBe(false)
    expect(body.summary).toMatchObject({
      drafts: 3,
      posBalance: 1,
      ambiguousZero: 1,
      unknown: 1,
    })
  })

  it('includes future-year drafts with allYears=1 or an explicit year', async () => {
    const all = await GET(
      getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1&allYears=1'),
    )
    const allBody = await all.json()
    expect(all.status).toBe(200)
    expect(allBody.allYears).toBe(true)
    expect(allBody.year).toBeNull()
    expect(allBody.rows.map((r: { number: string }) => r.number)).toContain('20270001')

    const y2027 = await GET(
      getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1&year=2027'),
    )
    const yBody = await y2027.json()
    expect(y2027.status).toBe(200)
    expect(yBody.year).toBe(2027)
    expect(yBody.rows.map((r: { number: string }) => r.number)).toEqual(['20270001'])
  })

  it('rejects an invalid year query (400)', async () => {
    const res = await GET(
      getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1&year=abc'),
    )
    expect(res.status).toBe(400)
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
  })

  it('bypasses the cached POS read with refresh=1', async () => {
    await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1&refresh=1'))
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({
      venueId: 'v1',
      force: true,
    })
  })

  it('still returns a preview with NOT CONNECTED rows when SwiftPOS is disconnected (manual path)', async () => {
    mocks.loadGiftCardPosLinkReport.mockResolvedValue({
      ok: true,
      report: makeReport(
        [
          cardRow('c1', '20260001', { linkState: 'NOT_CONNECTED' }),
          cardRow('c2', '20260002', { linkState: 'NOT_CONNECTED' }),
        ],
        {
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
          fetchedAt: null,
        },
      ),
    })
    const res = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('NOT_CONNECTED')
    expect(body.rows).toHaveLength(2)
    expect(body.rows.every((r: { signal: string; preselected: boolean }) => r.signal === 'NOT_CONNECTED' && !r.preselected)).toBe(true)
  })

  it('passes through loader venue errors and returns a generic 500 on unexpected throws', async () => {
    mocks.loadGiftCardPosLinkReport.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: 'Venue not found',
    })
    const missing = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'Venue not found' })

    mocks.loadGiftCardPosLinkReport.mockRejectedValueOnce(
      new Error('connect failed postgres://user:secret@db/hospo'),
    )
    const failed = await GET(getReq('/api/admin/gift-cards/reconcile-pos?venueId=v1'))
    expect(failed.status).toBe(500)
    const body = await failed.json()
    expect(body).toEqual({ error: 'COULD NOT LOAD SWIFT POS RECONCILE' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})

describe('POST /api/admin/gift-cards/reconcile-pos', () => {
  it('requires a session (401) and performance.giftcards.redeem (403)', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq('/api/admin/gift-cards/reconcile-pos', { cardIds: ['c1'] }))).status).toBe(401)
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.reconcileGiftCardsWithSwiftPos).not.toHaveBeenCalled()

    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await POST(postReq('/api/admin/gift-cards/reconcile-pos', { cardIds: ['c1'] }))
    expect(denied.status).toBe(403)
    expect(denied.headers.get('cache-control')).toContain('no-store')
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.reconcileGiftCardsWithSwiftPos).not.toHaveBeenCalled()
  })

  it('locks a single-venue MANAGER to the active venue and refuses another venue (403)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await POST(
      postReq(
        '/api/admin/gift-cards/reconcile-pos?venueId=v2',
        { cardIds: ['c1'] },
        'admin-active-venue=v1',
      ),
    )
    expect(res.status).toBe(403)
    expect(mocks.reconcileGiftCardsWithSwiftPos).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES without an explicit venueId (400 VENUE_REQUIRED)', async () => {
    const res = await POST(
      postReq('/api/admin/gift-cards/reconcile-pos', { cardIds: ['c1'] }, 'admin-active-venue=all'),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.reconcileGiftCardsWithSwiftPos).not.toHaveBeenCalled()
  })

  it('rejects an empty or invalid cardIds body with 400 before reading POS', async () => {
    const res = await POST(postReq('/api/admin/gift-cards/reconcile-pos', { cardIds: [] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Select at least one gift card' })
    expect(mocks.loadGiftCardPosLinkReport).not.toHaveBeenCalled()
    expect(mocks.reconcileGiftCardsWithSwiftPos).not.toHaveBeenCalled()
  })

  it('applies with the cached POS balances and returns reconciled/skipped results', async () => {
    mocks.reconcileGiftCardsWithSwiftPos.mockResolvedValue({
      reconciled: 2,
      reconciledIds: ['c1', 'c2'],
      skipped: [{ id: 'c5', number: '20260005', status: 'ISSUED' }],
    })
    const res = await POST(
      postReq(
        '/api/admin/gift-cards/reconcile-pos?venueId=v2',
        { cardIds: ['c1', 'c2', 'c5'] },
        'admin-active-venue=all',
      ),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mocks.loadGiftCardPosLinkReport).toHaveBeenCalledWith({ venueId: 'v2' })
    expect(mocks.reconcileGiftCardsWithSwiftPos).toHaveBeenCalledWith({
      venueId: 'v2',
      cardIds: ['c1', 'c2', 'c5'],
      actor: 'BEA',
      posBalances: { c1: 50, c2: 0, c3: null, c4: 100, c7: 10 },
      posState: 'OK',
      posFetchedAt: '2026-12-22T00:00:00.000Z',
    })
    expect(body).toEqual({
      success: true,
      reconciled: 2,
      reconciledIds: ['c1', 'c2'],
      skipped: [{ id: 'c5', number: '20260005', status: 'ISSUED' }],
    })
  })

  it('works manually when SwiftPOS is disconnected (no POS balances, $0 snapshots)', async () => {
    mocks.loadGiftCardPosLinkReport.mockResolvedValue({
      ok: true,
      report: makeReport(
        [
          cardRow('c1', '20260001', { linkState: 'NOT_CONNECTED' }),
          cardRow('c2', '20260002', { linkState: 'NOT_CONNECTED' }),
        ],
        {
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
          fetchedAt: null,
        },
      ),
    })
    const res = await POST(
      postReq('/api/admin/gift-cards/reconcile-pos?venueId=v1', { cardIds: ['c1', 'c2'] }),
    )
    expect(res.status).toBe(200)
    expect(mocks.reconcileGiftCardsWithSwiftPos).toHaveBeenCalledWith({
      venueId: 'v1',
      cardIds: ['c1', 'c2'],
      actor: 'BEA',
      posBalances: {},
      posState: 'NOT_CONNECTED',
      posFetchedAt: null,
    })
  })

  it('degrades to manual when the POS report loader throws and returns a generic 500 on apply errors', async () => {
    mocks.loadGiftCardPosLinkReport.mockRejectedValueOnce(new Error('vendor boom'))
    mocks.reconcileGiftCardsWithSwiftPos.mockRejectedValueOnce(
      new Error('connect failed postgres://user:secret@db/hospo'),
    )
    const res = await POST(
      postReq('/api/admin/gift-cards/reconcile-pos?venueId=v1', { cardIds: ['c1'] }),
    )
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'COULD NOT RECONCILE GIFT CARDS' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
    expect(mocks.reconcileGiftCardsWithSwiftPos).toHaveBeenCalledWith(
      expect.objectContaining({ posBalances: {}, posState: 'UNAVAILABLE', posFetchedAt: null }),
    )
  })
})
