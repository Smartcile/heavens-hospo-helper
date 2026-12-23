import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
    giftCard: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    customerMembership: { findMany: vi.fn() },
    customerGroup: { findFirst: vi.fn() },
  },
  resolveSwiftPosIdentity: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import {
  giftCardPosLinkMapping,
  linkGiftCardPosMember,
  loadGiftCardPosLinkReport,
  searchSwiftPosGiftCardMembers,
  unlinkGiftCardPosMember,
} from './swiftpos-members.server'
import { resetSwiftPosRouteCaches } from './swiftpos-route-cache.server'
import { encryptSecret } from './secret-encryption.server'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function venue(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    name: 'VENUE V1',
    timezone: 'Pacific/Auckland',
    deletedAt: null,
    sharingEnabled: false,
    sharingScopes: null,
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-v1:5080',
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

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
  build: 'V2.2.2',
}

const RAW_MEMBER = {
  memberNumber: 20260001,
  firstName: 'Alice',
  surname: 'Secret',
  membershipType: 3,
  membershipTypeDescription: 'GIFT CARD',
  membershipGroup: 1,
  membershipGroupDescription: 'GIFT CARDS',
  membershipStatus: 1,
  email: 'alice@example.com',
  mobile: '0211234567',
  homePhone: '095551234',
  address: '1 Private Road',
  accountBalance: 50,
  accountTotalSales: 0,
  accountLastSale: '2026-12-01T10:00:00',
  pointsBalance: 47.5,
}

const CARD_ROW = {
  id: 'gc-1',
  number: '20260001',
  status: 'ISSUED',
  amount: 50,
  redeemedAmount: 0,
  expiresAt: null,
}

const MEMBERSHIP_ROW = {
  giftCardId: 'gc-1',
  membershipNumber: '20260001',
  memberType: 'GIFT CARD',
  isActive: true,
  source: 'GIFT_CARD',
}

const GROUP_ROW = {
  swiftPosTypeActive: 3,
  swiftPosStatusActive: 1,
  swiftPosTypeRemoved: 9,
  swiftPosStatusRemoved: 0,
  swiftPosGroupCode: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.prisma.venue.findFirst.mockResolvedValue(venue())
  mocks.prisma.giftCard.findMany.mockResolvedValue([CARD_ROW])
  mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCard.update.mockResolvedValue({})
  mocks.prisma.customerMembership.findMany.mockResolvedValue([MEMBERSHIP_ROW])
  mocks.prisma.customerGroup.findFirst.mockResolvedValue(GROUP_ROW)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  globalThis.fetch = vi.fn(() =>
    Promise.resolve(jsonResponse([RAW_MEMBER])),
  ) as unknown as typeof fetch
})

describe('loadGiftCardPosLinkReport (#540 Phase 1)', () => {
  it('links cards via venue-scoped reads and a single GET /api/members with no write call', async () => {
    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report).toMatchObject({
      venueId: 'v1',
      venueName: 'VENUE V1',
      state: 'OK',
      error: null,
      cached: false,
    })
    expect(result.report.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(result.report.summary).toMatchObject({
      cards: 1,
      matched: 1,
      unmatched: 0,
      notConnected: 0,
      posMembers: 1,
      posMembersMatched: 1,
      posMembersUnmatched: 0,
      balanceProvided: true,
      pointsProvided: true,
    })
    expect(result.report.cards[0]).toMatchObject({
      cardId: 'gc-1',
      number: '20260001',
      linkState: 'LINKED',
      category: {
        type: { label: 'TYPE 3 — GIFT CARD' },
        group: { label: 'GROUP 1 — GIFT CARDS' },
      },
      categoryMismatch: false,
      statusMismatch: false,
    })
    expect(result.report.cards[0].member?.accountBalance).toBe(50)
    expect(result.report.cards[0].member?.accountTotalSales).toBe(0)
    expect(result.report.cards[0].member?.accountLastSale).toBe('2026-12-01T10:00:00')
    expect(result.report.cards[0].member?.pointsBalance).toBe(47.5)
    expect(result.report.cardsTruncated).toBe(false)
    expect(result.report.summary).toMatchObject({
      balanceFieldPresent: true,
      pointsFieldPresent: true,
    })

    // Every local read is scoped to the resolved venue (and excludes deleted rows).
    expect(mocks.prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v1', deletedAt: null } }),
    )
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null }, take: 2001 }),
    )
    expect(mocks.prisma.customerMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', deletedAt: null }),
      }),
    )
    expect(mocks.prisma.customerGroup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', slug: 'gift-cards', deletedAt: null },
        select: expect.objectContaining({ swiftPosGroupCode: true }),
      }),
    )

    const calls = (globalThis.fetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('http://swift-v1:5080/api/members')
    expect(String(calls[0][1]?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(['POST', 'PUT', 'PATCH', 'DELETE']).not.toContain(
      String(calls[0][1]?.method ?? 'GET').toUpperCase(),
    )

    // PII never reaches the admin report.
    const text = JSON.stringify(result.report)
    for (const value of ['Alice', 'Secret', 'alice@example.com', '0211234567', '095551234', '1 Private Road']) {
      expect(text).not.toContain(value)
    }
  })

  it('tolerates an old SwiftDOSnet build without pointsBalance', async () => {
    const oldMember: Record<string, unknown> = { ...RAW_MEMBER }
    delete oldMember.pointsBalance
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse([oldMember])),
    ) as unknown as typeof fetch

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.state).toBe('OK')
    expect(result.report.summary).toMatchObject({
      balanceProvided: true,
      pointsProvided: false,
      balanceFieldPresent: true,
      pointsFieldPresent: false,
    })
    expect(result.report.cards[0].member?.pointsBalance).toBeNull()
    expect(result.report.cards[0].member?.accountBalance).toBe(50)
  })

  it('distinguishes a build returning null balance fields from one omitting them', async () => {
    const nullBalanceMember = {
      ...RAW_MEMBER,
      accountBalance: null,
      pointsBalance: null,
    }
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ items: [nullBalanceMember] })),
    ) as unknown as typeof fetch

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.state).toBe('OK')
    expect(result.report.summary).toMatchObject({
      balanceProvided: false,
      pointsProvided: false,
      balanceFieldPresent: true,
      pointsFieldPresent: true,
    })
    expect(result.report.cards[0].member?.accountBalance).toBeNull()
    expect(result.report.cards[0].member?.pointsBalance).toBeNull()
  })

  it('caps the gift-card read at 2,000 cards and flags cardsTruncated', async () => {
    const manyCards = Array.from({ length: 2001 }, (_, index) => ({
      ...CARD_ROW,
      id: `gc-${index}`,
      number: String(20260001 + index),
    }))
    mocks.prisma.giftCard.findMany.mockResolvedValue(manyCards)
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2001 }),
    )
    expect(result.report.cardsTruncated).toBe(true)
    expect(result.report.cards).toHaveLength(2000)
    expect(result.report.summary.cards).toBe(2000)
  })

  it('sends the decrypted Bearer token on the members GET but never exposes it', async () => {
    const token = 'sdos_MembersSecretToken1234'
    mocks.prisma.venue.findFirst.mockResolvedValue(
      venue({
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret(token),
        swiftPosTokenUpdatedAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    )

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(result.ok).toBe(true)

    const calls = (globalThis.fetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).not.toContain(token)
    const headers = (calls[0][1]?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${token}`)
    const text = JSON.stringify(result.ok ? result.report : result)
    expect(text).not.toContain(token)
  })

  it('caches the vendor read for repeated loads, bypasses with force, and still re-runs guards', async () => {
    const first = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    const second = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(first.ok && first.report.cached).toBe(false)
    expect(second.ok && second.report.cached).toBe(true)
    if (first.ok && second.ok) {
      expect(second.report.fetchedAt).toBe(first.report.fetchedAt)
    }
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1)
    // Local state is read fresh every request; every guard runs before the cache.
    expect(mocks.prisma.venue.findFirst).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledTimes(2)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)

    const forced = await loadGiftCardPosLinkReport({ venueId: 'v1', force: true })
    expect(forced.ok && forced.report.cached).toBe(false)
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(2)
  })

  it('does not cache a vendor failure', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Members unavailable', detail: 'LIVE SQL OFFLINE' }, 500)),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const failed = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(failed.ok).toBe(true)
    if (failed.ok) {
      expect(failed.report.state).toBe('UNAVAILABLE')
      expect(failed.report.error).toContain('LIVE SQL OFFLINE')
      expect(failed.report.cards[0].linkState).toBe('NOT_CONNECTED')
      expect(failed.report.summary).toMatchObject({
        balanceProvided: false,
        pointsProvided: false,
      })
    }

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse([RAW_MEMBER])))
    const second = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(second.ok && second.report.state).toBe('OK')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('returns NOT_CONNECTED per card without calling the vendor when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findFirst.mockResolvedValue(venue({ swiftPosBaseUrl: null }))

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report).toMatchObject({
      state: 'NOT_CONNECTED',
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      fetchedAt: null,
      cached: false,
    })
    expect(result.report.cards[0].linkState).toBe('NOT_CONNECTED')
    expect(result.report.summary.notConnected).toBe(1)
    expect(result.report.summary).toMatchObject({
      balanceProvided: false,
      pointsProvided: false,
    })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
  })

  it('fails closed on a broken shared SwiftPOS source and on an identity mismatch', async () => {
    mocks.prisma.venue.findFirst.mockResolvedValue(
      venue({
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: null,
      }),
    )
    const broken = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(broken.ok && broken.report.state).toBe('UNAVAILABLE')
    expect(globalThis.fetch).not.toHaveBeenCalled()

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findFirst.mockResolvedValue(venue())
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      ...OK_IDENTITY,
      status: 'MISMATCH',
      canProceed: false,
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    const blocked = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(blocked.ok && blocked.report.state).toBe('IDENTITY_BLOCKED')
    if (blocked.ok) {
      expect(blocked.report.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
      expect(blocked.report.cards[0].linkState).toBe('NOT_CONNECTED')
    }

    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      ...OK_IDENTITY,
      status: 'AUTH_REQUIRED',
      canProceed: false,
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
    })
    const authRequired = await loadGiftCardPosLinkReport({ venueId: 'v1', force: true })
    expect(authRequired.ok && authRequired.report.state).toBe('AUTH_FAILED')
    if (authRequired.ok) expect(authRequired.report.authFailed).toBe(true)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('maps vendor 404, 401/403 and ProblemDetails failures to report states', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse({ title: 'Not Found' }, 404)),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const missing = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(missing.ok && missing.report.state).toBe('NOT_AVAILABLE')
    if (missing.ok) {
      expect(missing.report.error).toContain('SWIFTPOS MEMBERS ARE NOT AVAILABLE ON THIS SWIFTDOSNET BUILD')
      expect(missing.report.error).toContain('BUILD V2.2.2')
    }

    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ error: 'SCOPE_DENIED' }, 403)),
    )
    const denied = await loadGiftCardPosLinkReport({ venueId: 'v1', force: true })
    expect(denied.ok && denied.report.state).toBe('AUTH_FAILED')
    if (denied.ok) {
      expect(denied.report).toMatchObject({
        error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
        authFailed: true,
        vendorCode: 'SCOPE_DENIED',
      })
    }

    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({ title: 'Members unavailable', detail: 'LIVE SQL OFFLINE' }, 503),
      ),
    )
    const down = await loadGiftCardPosLinkReport({ venueId: 'v1', force: true })
    expect(down.ok && down.report.state).toBe('UNAVAILABLE')
    if (down.ok) expect(down.report.error).toContain('LIVE SQL OFFLINE')
  })

  it('caps and flattens an oversized vendor error detail before surfacing it', async () => {
    const longDetail = `LIVE SQL OFFLINE\n\t${'sensitive-vendor-output '.repeat(200)}TAIL_MARKER`
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse({ title: 'Members unavailable', detail: longDetail }, 503),
      ),
    ) as unknown as typeof fetch

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.state).toBe('UNAVAILABLE')
    expect(result.report.error).toBeTruthy()
    expect(result.report.error!.length).toBeLessThanOrEqual(240)
    expect(result.report.error).toContain('LIVE SQL OFFLINE')
    expect(result.report.error).not.toMatch(/[\r\n\t]/)
    expect(result.report.error).not.toContain('TAIL_MARKER')
    expect(result.report.error!.endsWith('...')).toBe(true)
  })

  it('treats an unrecognised 200 members shape as UNAVAILABLE and never caches the empty list', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse({ unexpected: 'shape' })),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(first.ok).toBe(true)
    if (first.ok) {
      expect(first.report.state).toBe('UNAVAILABLE')
      expect(first.report.error).toBe('SWIFTDOSNET RETURNED AN INVALID MEMBERS RESPONSE')
      expect(first.report.cards[0].linkState).toBe('NOT_CONNECTED')
    }

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse([RAW_MEMBER])))
    const second = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(second.ok && second.report.state).toBe('OK')
    expect(second.ok && second.report.cached).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('never echoes a malformed members body (PII could be in the parse detail)', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON: alice@example.com')
        },
      } as unknown as Response),
    ) as unknown as typeof fetch

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.state).toBe('UNAVAILABLE')
    expect(result.report.error).toBe('SWIFTDOSNET RETURNED AN INVALID MEMBERS RESPONSE')
    expect(JSON.stringify(result.report)).not.toContain('alice@example.com')
  })

  it('returns 404 for a missing venue and uses the group mapping or defaults', async () => {
    expect(giftCardPosLinkMapping(null)).toEqual({
      typeActive: 3,
      statusActive: 1,
      typeRemoved: 9,
      statusRemoved: 0,
      groupCode: null,
    })
    expect(
      giftCardPosLinkMapping({
        swiftPosTypeActive: 7,
        swiftPosStatusActive: 2,
        swiftPosTypeRemoved: 8,
        swiftPosStatusRemoved: 5,
        swiftPosGroupCode: 3,
      }),
    ).toEqual({
      typeActive: 7,
      statusActive: 2,
      typeRemoved: 8,
      statusRemoved: 5,
      groupCode: 3,
    })
    expect(
      giftCardPosLinkMapping({ ...GROUP_ROW, swiftPosGroupCode: 0 }).groupCode,
    ).toBe(0)

    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...GROUP_ROW,
      swiftPosTypeActive: 7,
    })
    const custom = await loadGiftCardPosLinkReport({ venueId: 'v1' })
    expect(custom.ok && custom.report.summary.categoryMismatch).toBe(1)

    mocks.prisma.venue.findFirst.mockResolvedValue(null)
    const missing = await loadGiftCardPosLinkReport({ venueId: 'nope' })
    expect(missing).toEqual({ ok: false, status: 404, error: 'Venue not found' })
  })

  it('returns persisted manual link fields and the not-in-HHH list (#579)', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { ...CARD_ROW, swiftPosMemberNumber: 20260009 },
    ])
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse([RAW_MEMBER, { ...RAW_MEMBER, memberNumber: 20260009 }]),
      ),
    ) as unknown as typeof fetch

    const result = await loadGiftCardPosLinkReport({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosMemberNumber: true }),
      }),
    )
    expect(result.report.cards[0]).toMatchObject({
      linkState: 'LINKED',
      linkedManually: true,
      swiftPosMemberNumber: 20260009,
      member: { memberNumber: 20260009 },
    })
    expect(result.report.summary).toMatchObject({
      posMembers: 2,
      posMembersMatched: 1,
      posGiftCardMembers: 2,
      posGiftCardMembersMatched: 1,
      posGiftCardMembersNotInHhh: 1,
      otherPosMembers: 0,
    })
    expect(result.report.posGiftCardsNotInHhh.map((m) => m.memberNumber)).toEqual([20260001])
  })
})

describe('linkGiftCardPosMember / unlinkGiftCardPosMember (#579)', () => {
  const LIVE_CARD = { id: 'gc-1', number: '20260001', swiftPosMemberNumber: null, history: [] }

  it('rejects an invalid member number (422) before any DB or vendor read', async () => {
    for (const raw of ['abc', '0', null, undefined, -5, 1.5]) {
      const result = await linkGiftCardPosMember({
        venueId: 'v1',
        cardId: 'gc-1',
        memberNumber: raw,
      })
      expect(result).toEqual({ ok: false, status: 422, error: 'INVALID SWIFT POS MEMBER NUMBER' })
    }
    expect(mocks.prisma.giftCard.findFirst).not.toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('returns 404 when the live venue-scoped card does not exist', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
    const result = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'missing',
      memberNumber: 20260009,
    })
    expect(result).toEqual({ ok: false, status: 404, error: 'GIFT CARD NOT FOUND' })
    expect(mocks.prisma.giftCard.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'missing', venueId: 'v1', deletedAt: null },
      }),
    )
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('returns 409 when another live card claims the member manually or automatically', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)

    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'gc-2', number: '20260002', swiftPosMemberNumber: 20260009 },
    ])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])
    const manual = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: 20260009,
    })
    expect(manual).toMatchObject({ ok: false, status: 409 })
    if (!manual.ok) expect(manual.error).toContain('ALREADY CLAIMED BY CARD #20260002')
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, id: { not: 'gc-1' } },
      }),
    )
    expect(globalThis.fetch).not.toHaveBeenCalled()

    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'gc-2', number: '20260009', swiftPosMemberNumber: null },
    ])
    const auto = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: '20260009',
    })
    expect(auto).toMatchObject({ ok: false, status: 409 })
    expect(globalThis.fetch).not.toHaveBeenCalled()

    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { id: 'gc-2', number: 'not-a-number', swiftPosMemberNumber: null },
    ])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([
      { giftCardId: 'gc-2', membershipNumber: '20260009' },
    ])
    const autoViaMembership = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: 20260009,
    })
    expect(autoViaMembership).toMatchObject({ ok: false, status: 409 })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('rejects an unknown member or a non-gift-card member type (422)', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])

    const unknown = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: 20269999,
    })
    expect(unknown).toEqual({
      ok: false,
      status: 422,
      error: 'SWIFT POS MEMBER #20269999 NOT FOUND',
    })

    resetSwiftPosRouteCaches()
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse([
          { ...RAW_MEMBER, memberNumber: 20260009, membershipType: 7, membershipTypeDescription: 'STAFF' },
        ]),
      ),
    ) as unknown as typeof fetch
    const wrongType = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: 20260009,
    })
    expect(wrongType).toMatchObject({ ok: false, status: 422 })
    if (!wrongType.ok) expect(wrongType.error).toContain('NOT A GIFT CARDS MEMBER')
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('rejects a mapped gift-card type outside the configured membership group (422)', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])
    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...GROUP_ROW,
      swiftPosTypeActive: 3,
      swiftPosGroupCode: 0,
    })
    resetSwiftPosRouteCaches()
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse([
          { ...RAW_MEMBER, memberNumber: 20260009, membershipType: 3, membershipGroup: 1 },
        ]),
      ),
    ) as unknown as typeof fetch

    const result = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: '20260009',
    })

    expect(result).toMatchObject({ ok: false, status: 422 })
    if (!result.ok) {
      expect(result.error).toContain('NOT A GIFT CARDS MEMBER')
      expect(result.error).toContain('GROUP 1')
      expect(result.error).toContain('OUTSIDE THE MAPPED GROUP')
    }
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('links a mapped gift-card member, appends POS_LINK history and never writes to SwiftPOS', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse([{ ...RAW_MEMBER, memberNumber: 20260009 }])),
    ) as unknown as typeof fetch

    const result = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: '20260009',
    })

    expect(result).toEqual({
      ok: true,
      cardId: 'gc-1',
      number: '20260001',
      swiftPosMemberNumber: 20260009,
    })
    expect(mocks.prisma.giftCard.update).toHaveBeenCalledTimes(1)
    const updateArg = mocks.prisma.giftCard.update.mock.calls[0][0] as {
      where: { id: string }
      data: { swiftPosMemberNumber: number; history: Array<{ type: string; note: string }> }
    }
    expect(updateArg.where).toEqual({ id: 'gc-1' })
    expect(updateArg.data.swiftPosMemberNumber).toBe(20260009)
    expect(updateArg.data.history[0]).toMatchObject({ type: 'POS_LINK' })
    expect(updateArg.data.history[0].note).toContain('#20260009')
    expect(JSON.stringify(updateArg.data.history)).not.toContain('Alice')
    expect(JSON.stringify(updateArg.data.history)).not.toContain('alice@example.com')

    const calls = (globalThis.fetch as unknown as {
      mock: { calls: Array<[string, RequestInit?]> }
    }).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('http://swift-v1:5080/api/members')
    expect(String(calls[0][1]?.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('returns 400 when SwiftPOS is not connected and does not update the card', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    mocks.prisma.customerMembership.findMany.mockResolvedValue([])
    mocks.prisma.venue.findFirst.mockResolvedValue(venue({ swiftPosBaseUrl: null }))

    const result = await linkGiftCardPosMember({
      venueId: 'v1',
      cardId: 'gc-1',
      memberNumber: 20260009,
    })
    expect(result).toMatchObject({ ok: false, status: 400 })
    if (!result.ok) expect(result.error).toContain('SWIFTPOS NOT CONNECTED')
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('clears a manual link with POS_UNLINK history and is idempotent when unset', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue({
      ...LIVE_CARD,
      swiftPosMemberNumber: 20260009,
    })
    const unlinked = await unlinkGiftCardPosMember({ venueId: 'v1', cardId: 'gc-1' })
    expect(unlinked).toEqual({
      ok: true,
      cardId: 'gc-1',
      number: '20260001',
      swiftPosMemberNumber: null,
      unlinked: true,
    })
    const updateArg = mocks.prisma.giftCard.update.mock.calls[0][0] as {
      data: { swiftPosMemberNumber: null; history: Array<{ type: string; note: string }> }
    }
    expect(updateArg.data.swiftPosMemberNumber).toBeNull()
    expect(updateArg.data.history[0]).toMatchObject({ type: 'POS_UNLINK' })
    expect(updateArg.data.history[0].note).toContain('#20260009')

    mocks.prisma.giftCard.update.mockClear()
    mocks.prisma.giftCard.findFirst.mockResolvedValue(LIVE_CARD)
    const noop = await unlinkGiftCardPosMember({ venueId: 'v1', cardId: 'gc-1' })
    expect(noop).toMatchObject({ ok: true, swiftPosMemberNumber: null, unlinked: false })
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('returns 404 when unlinking a missing card', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(null)
    const result = await unlinkGiftCardPosMember({ venueId: 'v1', cardId: 'missing' })
    expect(result).toEqual({ ok: false, status: 404, error: 'GIFT CARD NOT FOUND' })
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })
})

describe('searchSwiftPosGiftCardMembers (#579)', () => {
  it('filters to mapped gift-card types, searches, caps/truncates, strips PII and reuses the cache', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        jsonResponse([
          { ...RAW_MEMBER, memberNumber: 20260002, membershipType: 3 },
          { ...RAW_MEMBER, memberNumber: 20260001, membershipType: 3 },
          { ...RAW_MEMBER, memberNumber: 20260003, membershipType: 9, membershipTypeDescription: 'REMOVED' },
          { ...RAW_MEMBER, memberNumber: 20260004, membershipType: 7, membershipTypeDescription: 'STAFF' },
        ]),
      ),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const capped = await searchSwiftPosGiftCardMembers({ venueId: 'v1', limit: 2 })
    expect(capped.ok).toBe(true)
    if (!capped.ok) return
    expect(capped.members.map((m) => m.memberNumber)).toEqual([20260001, 20260002])
    expect(capped.truncated).toBe(true)
    expect(capped.cached).toBe(false)
    expect(JSON.stringify(capped)).not.toContain('Alice')
    expect(JSON.stringify(capped)).not.toContain('alice@example.com')

    const byNumber = await searchSwiftPosGiftCardMembers({ venueId: 'v1', query: '20260003' })
    expect(byNumber.ok).toBe(true)
    if (!byNumber.ok) return
    expect(byNumber.members.map((m) => m.memberNumber)).toEqual([20260003])
    expect(byNumber.truncated).toBe(false)
    expect(byNumber.cached).toBe(true)

    const byDescription = await searchSwiftPosGiftCardMembers({ venueId: 'v1', query: 'removed' })
    expect(byDescription.ok).toBe(true)
    if (!byDescription.ok) return
    expect(byDescription.members.map((m) => m.memberNumber)).toEqual([20260003])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit?]
    expect(url).toBe('http://swift-v1:5080/api/members')
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('excludes out-of-scope membership groups from the gift-card picker', async () => {
    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...GROUP_ROW,
      swiftPosGroupCode: 0,
    })
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        jsonResponse([
          { ...RAW_MEMBER, memberNumber: 20260001, membershipGroup: 0 },
          { ...RAW_MEMBER, memberNumber: 20240001, membershipGroup: 1 },
          { ...RAW_MEMBER, memberNumber: 20260002, membershipGroup: null },
        ]),
      ),
    ) as unknown as typeof fetch

    const result = await searchSwiftPosGiftCardMembers({ venueId: 'v1' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.members.map((m) => m.memberNumber)).toEqual([20260001])
    expect(mocks.prisma.customerGroup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ swiftPosGroupCode: true }),
      }),
    )
  })

  it('maps a missing venue (404) and a disconnected venue (400)', async () => {
    mocks.prisma.venue.findFirst.mockResolvedValue(null)
    expect(await searchSwiftPosGiftCardMembers({ venueId: 'nope' })).toEqual({
      ok: false,
      status: 404,
      error: 'Venue not found',
    })

    mocks.prisma.venue.findFirst.mockResolvedValue(venue({ swiftPosBaseUrl: null }))
    const disconnected = await searchSwiftPosGiftCardMembers({ venueId: 'v1' })
    expect(disconnected).toMatchObject({ ok: false, status: 400 })
    if (!disconnected.ok) expect(disconnected.error).toContain('SWIFTPOS NOT CONNECTED')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
