import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const fn = () => vi.fn()
  return {
    prisma: {
      venue: { findUnique: fn() },
      swiftPosPromotion: {
        findMany: fn(),
        create: fn(),
        update: fn(),
        updateMany: fn(),
      },
      swiftPosPromotionSyncState: {
        create: fn(),
        updateMany: fn(),
        findUnique: fn(),
      },
      $transaction: fn(),
    },
    resolveSwiftPosVenue: fn(),
    resolveSwiftPosIdentity: fn(),
    fetchPromotions: fn(),
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma, Prisma: {} }))
vi.mock('@/lib/swiftpos-source.server', () => ({
  SWIFTPOS_CONSUMER_SELECT: { id: true, name: true },
  resolveSwiftPosVenue: mocks.resolveSwiftPosVenue,
}))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchPromotions: mocks.fetchPromotions }
})

import {
  SWIFTPOS_PROMOTIONS_BUSY_MESSAGE,
  SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE,
  parsePromotionsPayload,
} from '@/lib/swiftpos-promotions'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'
import {
  loadVenuePromotionState,
  promotionSyncStateView,
  syncVenuePromotions,
} from '@/lib/swiftpos-promotions.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'

const NOW = new Date('2026-12-30T00:00:00.000Z') // 2026-12-30 13:00 NZDT (Wednesday)

const PAYLOAD = {
  promotions: [
    {
      promotionId: 25,
      name: 'Cocktail Happy Hour',
      promotionType: 1,
      enabled: true,
      startDate: '1970-01-01T00:00:00',
      endDate: '2050-12-31T00:00:00',
      daysOfWeek: 127,
      startTime: '15:00:00',
      endTime: '23:59:59',
      locations: '1',
      items: [{ inventoryCode: 'APEROL', priceLevel: 1, promotionPrice: 14 }],
    },
  ],
  happyHours: [],
  discounts: [
    {
      discountId: 11,
      name: '10% Discount',
      enabled: true,
      discountType: 0,
      discountAmount: 10,
      locations: '1,2',
    },
  ],
  mixAndMatch: [
    {
      mmid: 2,
      ruleName: 'Kids Eat Free Promo',
      ruleType: 3,
      familyId: 47,
      locations: '1',
      familyProducts: [{ familyId: 47, productCode: 'KIDS-PIZZA' }],
    },
  ],
  combos: [],
  priceLevels: [{ priceLevel: 1, description: 'Normal/Eatery', displayName: 'Eatery' }],
}

const PARSED = parsePromotionsPayload(PAYLOAD)

function venueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    name: 'VENUE V1',
    timezone: 'Pacific/Auckland',
    deletedAt: null,
    sharingEnabled: false,
    sharingScopes: null,
    sharedSwiftPosVenueId: null,
    sharedSwiftPosVenue: null,
    swiftPosBaseUrl: 'http://swiftdosnet.local',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    ...overrides,
  }
}

function sourceContext(venue = venueRow()) {
  return {
    ok: true,
    context: {
      consumerVenueId: venue.id,
      consumerVenueName: venue.name,
      consumerTimezone: venue.timezone,
      sourceVenueId: venue.id,
      sourceVenueName: venue.name,
      shared: false,
      baseUrl: venue.swiftPosBaseUrl,
      connection: {
        baseUrl: venue.swiftPosBaseUrl,
        authMode: 'NONE',
        authToken: null,
      },
      authMode: 'NONE',
      authConfigured: false,
      authHint: null,
      tokenUpdatedAt: null,
      fingerprint: 'fp',
      config: {
        tradingDayStart: '06:00',
        salesPullTime: '06:05',
        salesRefreshMinutes: 5,
        docketRefreshSeconds: 5,
      },
    },
  }
}

function existingPromotionRow(overrides: Record<string, unknown> = {}) {
  const def = PARSED.sections.PROMOTION[0]
  return {
    id: 'row-25',
    section: def.section,
    externalId: def.externalId,
    name: def.name,
    kind: def.kind,
    active: def.active,
    startsOn: def.startsOn,
    endsOn: def.endsOn,
    daysOfWeek: def.daysOfWeek,
    startTime: def.startTime,
    endTime: def.endTime,
    locations: def.locations,
    priceLevels: def.priceLevels,
    familyId: def.familyId,
    detail: def.detail,
    raw: def.raw,
    deletedAt: null,
    ...overrides,
  }
}

let stateRow: Record<string, unknown> | null = null
let busy = false

beforeEach(() => {
  vi.clearAllMocks()
  stateRow = null
  busy = false
  mocks.prisma.venue.findUnique.mockResolvedValue(venueRow())
  mocks.resolveSwiftPosVenue.mockResolvedValue(sourceContext())
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    canProceed: true,
    message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  })
  mocks.fetchPromotions.mockResolvedValue(PARSED)
  mocks.prisma.swiftPosPromotion.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosPromotion.create.mockResolvedValue({ id: 'created' })
  mocks.prisma.swiftPosPromotion.update.mockResolvedValue({ id: 'updated' })
  mocks.prisma.swiftPosPromotion.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.swiftPosPromotionSyncState.create.mockImplementation(async () => {
    stateRow = stateRow ?? { venueId: 'v1', definitionCount: 0, sectionCounts: null }
    return { id: 'state-1' }
  })
  mocks.prisma.swiftPosPromotionSyncState.updateMany.mockImplementation(
    async ({ data }: { where?: unknown; data?: Record<string, unknown> }) => {
      const payload = data ?? {}
      if (typeof payload.runningToken === 'string') {
        if (busy) return { count: 0 }
        stateRow = { ...(stateRow ?? { venueId: 'v1' }), ...payload }
        return { count: 1 }
      }
      if (payload.runningToken === null) {
        stateRow = { ...(stateRow ?? { venueId: 'v1' }), ...payload }
        return { count: 1 }
      }
      stateRow = { ...(stateRow ?? { venueId: 'v1' }), ...payload }
      return { count: 1 }
    },
  )
  mocks.prisma.swiftPosPromotionSyncState.findUnique.mockImplementation(async () => stateRow)
  mocks.prisma.$transaction.mockImplementation(
    async (
      fn: (tx: {
        swiftPosPromotion: {
          create: typeof mocks.prisma.swiftPosPromotion.create
          update: typeof mocks.prisma.swiftPosPromotion.update
          updateMany: typeof mocks.prisma.swiftPosPromotion.updateMany
        }
        swiftPosPromotionSyncState: {
          updateMany: typeof mocks.prisma.swiftPosPromotionSyncState.updateMany
        }
      }) => Promise<void>,
    ) =>
      fn({
        swiftPosPromotion: {
          create: mocks.prisma.swiftPosPromotion.create,
          update: mocks.prisma.swiftPosPromotion.update,
          updateMany: mocks.prisma.swiftPosPromotion.updateMany,
        },
        swiftPosPromotionSyncState: {
          updateMany: mocks.prisma.swiftPosPromotionSyncState.updateMany,
        },
      }),
  )
})

describe('syncVenuePromotions', () => {
  it('maps a vendor 404 to NOT_AVAILABLE without deactivating anything', async () => {
    mocks.fetchPromotions.mockRejectedValue(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('NOT_AVAILABLE')
    expect(result.error).toBe(SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE)
    expect(result.counts).toBeNull()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(stateRow?.lastStatus).toBe('NOT_AVAILABLE')
    expect(stateRow?.lastError).toBe(SWIFTPOS_PROMOTIONS_UNAVAILABLE_MESSAGE)
  })

  it('maps vendor 401/403 to AUTH_FAILED', async () => {
    mocks.fetchPromotions.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('AUTH_FAILED')
    expect(result.authFailed).toBe(true)
    expect(result.error).toBe(SWIFTPOS_AUTH_FAILED_MESSAGE)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(stateRow?.lastStatus).toBe('AUTH_FAILED')
  })

  it('maps other vendor failures to FAILED and keeps the lock release', async () => {
    mocks.fetchPromotions.mockRejectedValue(new SwiftPosHttpError(500, 'store down'))

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('FAILED')
    expect(result.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    // Lock released in finally.
    expect(
      mocks.prisma.swiftPosPromotionSyncState.updateMany.mock.calls.some(
        ([arg]) => arg?.data?.runningToken === null,
      ),
    ).toBe(true)
  })

  it('blocks on identity before calling the vendor and claims no lock', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'AUTH_REQUIRED',
      canProceed: false,
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
    })

    const auth = await syncVenuePromotions({ venueId: 'v1', now: NOW })
    expect(auth.state).toBe('AUTH_FAILED')
    expect(auth.authFailed).toBe(true)
    expect(mocks.fetchPromotions).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosPromotionSyncState.updateMany).not.toHaveBeenCalled()

    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      canProceed: false,
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    const mismatch = await syncVenuePromotions({ venueId: 'v1', now: NOW })
    expect(mismatch.state).toBe('FAILED')
    expect(mismatch.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchPromotions).not.toHaveBeenCalled()
  })

  it('returns FAILED when the venue is not connected', async () => {
    mocks.resolveSwiftPosVenue.mockResolvedValue(
      sourceContext(venueRow({ swiftPosBaseUrl: null })),
    )
    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })
    expect(result.state).toBe('FAILED')
    expect(result.error).toContain('SWIFTPOS NOT CONNECTED')
    expect(mocks.fetchPromotions).not.toHaveBeenCalled()
  })

  it('returns BUSY when the claim is held by another run', async () => {
    busy = true
    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })
    expect(result.state).toBe('BUSY')
    expect(result.error).toBe(SWIFTPOS_PROMOTIONS_BUSY_MESSAGE)
    expect(mocks.fetchPromotions).not.toHaveBeenCalled()
  })

  it('creates all new definitions in one transaction and stamps state', async () => {
    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('OK')
    expect(result.counts).toEqual({ create: 4, update: 0, unchanged: 0, deactivate: 0, total: 4 })
    expect(result.sectionCounts).toMatchObject({ PROMOTION: 1, DISCOUNT: 1, MIX_MATCH: 1 })
    expect(mocks.prisma.swiftPosPromotion.create).toHaveBeenCalledTimes(4)
    expect(mocks.prisma.swiftPosPromotion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueId: 'v1',
          section: 'PROMOTION',
          externalId: '25',
          name: 'Cocktail Happy Hour',
          lastSyncedAt: NOW,
        }),
      }),
    )
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(stateRow?.lastStatus).toBe('OK')
    expect(stateRow?.lastSuccessAt).toBe(NOW)
    expect(stateRow?.definitionCount).toBe(4)
    expect(result.syncState?.lastSuccessAt).toBe(NOW.toISOString())
  })

  it('is idempotent: identical rows stay unchanged (no create/update, lastSyncedAt bumped)', async () => {
    const existing = [
      existingPromotionRow(),
      {
        ...existingPromotionRow(),
        id: 'row-11',
        section: 'DISCOUNT',
        externalId: '11',
        name: '10% Discount',
        kind: '0',
        active: true,
        startsOn: null,
        endsOn: null,
        daysOfWeek: null,
        startTime: null,
        endTime: null,
        locations: '1,2',
        priceLevels: null,
        familyId: null,
        detail: PARSED.sections.DISCOUNT[0].detail,
        raw: PARSED.sections.DISCOUNT[0].raw,
      },
      {
        ...existingPromotionRow(),
        id: 'row-2',
        section: 'MIX_MATCH',
        externalId: '2',
        name: 'Kids Eat Free Promo',
        kind: '3',
        active: null,
        startsOn: null,
        endsOn: null,
        daysOfWeek: null,
        startTime: null,
        endTime: null,
        locations: '1',
        priceLevels: null,
        familyId: '47',
        detail: PARSED.sections.MIX_MATCH[0].detail,
        raw: PARSED.sections.MIX_MATCH[0].raw,
      },
      {
        ...existingPromotionRow(),
        id: 'row-pl1',
        section: 'PRICE_LEVEL',
        externalId: '1',
        name: 'Eatery',
        kind: null,
        active: null,
        startsOn: null,
        endsOn: null,
        daysOfWeek: null,
        startTime: null,
        endTime: null,
        locations: null,
        priceLevels: null,
        familyId: null,
        detail: PARSED.sections.PRICE_LEVEL[0].detail,
        raw: PARSED.sections.PRICE_LEVEL[0].raw,
      },
    ]
    mocks.prisma.swiftPosPromotion.findMany.mockResolvedValue(existing)

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('OK')
    expect(result.counts).toEqual({ create: 0, update: 0, unchanged: 4, deactivate: 0, total: 4 })
    expect(mocks.prisma.swiftPosPromotion.create).not.toHaveBeenCalled()
    expect(mocks.prisma.swiftPosPromotion.update).not.toHaveBeenCalled()
    // Unchanged live rows still get their verified lastSyncedAt bumped.
    expect(mocks.prisma.swiftPosPromotion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        data: { lastSyncedAt: NOW },
      }),
    )
  })

  it('revives a soft-deleted row in place and deactivates rows missing from a complete payload', async () => {
    mocks.prisma.swiftPosPromotion.findMany.mockResolvedValue([
      existingPromotionRow({ id: 'row-25', deletedAt: new Date('2026-12-01T00:00:00.000Z') }),
      {
        ...existingPromotionRow(),
        id: 'row-gone',
        section: 'COMBO',
        externalId: '99',
        name: 'GONE COMBO',
      },
    ])

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('OK')
    expect(result.counts).toMatchObject({ create: 3, update: 1, unchanged: 0, deactivate: 1 })
    expect(mocks.prisma.swiftPosPromotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'row-25' },
        data: expect.objectContaining({
          name: 'Cocktail Happy Hour',
          deletedAt: null,
          lastSyncedAt: NOW,
        }),
      }),
    )
    expect(mocks.prisma.swiftPosPromotion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', id: { in: ['row-gone'] } },
        data: { deletedAt: NOW },
      }),
    )
  })

  it('never deactivates on a truncated payload (missing section)', async () => {
    const truncated = parsePromotionsPayload({
      promotions: PAYLOAD.promotions,
      discounts: PAYLOAD.discounts,
      // happyHours / mixAndMatch / combos / priceLevels missing → incomplete.
    })
    mocks.fetchPromotions.mockResolvedValue(truncated)
    mocks.prisma.swiftPosPromotion.findMany.mockResolvedValue([
      {
        ...existingPromotionRow(),
        id: 'row-gone',
        section: 'COMBO',
        externalId: '99',
      },
    ])

    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })

    expect(result.state).toBe('OK')
    expect(result.truncated).toBe(true)
    expect(result.counts).toMatchObject({ deactivate: 0 })
    expect(mocks.prisma.swiftPosPromotion.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { deletedAt: NOW } }),
    )
  })

  it('fails honestly when the payload shape is unexpected (no deactivation)', async () => {
    mocks.fetchPromotions.mockResolvedValue(parsePromotionsPayload({ nonsense: true }))
    const result = await syncVenuePromotions({ venueId: 'v1', now: NOW })
    expect(result.state).toBe('FAILED')
    expect(result.error).toBe('UNEXPECTED SWIFT POS PROMOTIONS RESPONSE')
    expect(mocks.prisma.swiftPosPromotion.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(stateRow?.lastStatus).toBe('FAILED')
  })
})

describe('loadVenuePromotionState + sync state view', () => {
  it('computes lifecycle from the venue-local wall clock and counts per section', async () => {
    const def = PARSED.sections.PROMOTION[0]
    mocks.prisma.swiftPosPromotion.findMany.mockResolvedValue([
      {
        id: 'row-25',
        section: 'PROMOTION',
        externalId: '25',
        name: def.name,
        kind: def.kind,
        active: true,
        startsOn: def.startsOn,
        endsOn: def.endsOn,
        daysOfWeek: def.daysOfWeek,
        startTime: def.startTime,
        endTime: def.endTime,
        locations: def.locations,
        priceLevels: null,
        familyId: null,
        detail: def.detail,
        lastSyncedAt: NOW,
      },
    ])
    stateRow = {
      venueId: 'v1',
      lastAttemptAt: NOW,
      lastSuccessAt: NOW,
      lastStatus: 'OK',
      lastError: null,
      lastTrigger: 'MANUAL',
      definitionCount: 4,
      sectionCounts: { PROMOTION: 1 },
      runningSince: null,
    }

    // 2026-12-30 16:00 NZDT → Wednesday 16:00, inside 15:00–23:59.
    const state = await loadVenuePromotionState({
      venueId: 'v1',
      timezone: 'Pacific/Auckland',
      now: new Date('2026-12-30T03:00:00.000Z'),
    })

    expect(state.definitions).toHaveLength(1)
    expect(state.definitions[0].lifecycle).toBe('ACTIVE')
    expect(state.counts.PROMOTION).toBe(1)
    expect(state.counts.DISCOUNT).toBe(0)
    expect(state.syncState?.lastStatus).toBe('OK')
    expect(state.syncState?.lastSuccessAt).toBe(NOW.toISOString())
  })

  it('flags a stale lock as not running', () => {
    const fresh = promotionSyncStateView(
      {
        lastAttemptAt: NOW,
        lastSuccessAt: null,
        lastStatus: null,
        lastError: null,
        lastTrigger: null,
        definitionCount: 0,
        sectionCounts: null,
        runningSince: NOW,
      },
      new Date(NOW.getTime() + 60_000),
    )
    expect(fresh?.running).toBe(true)
    const stale = promotionSyncStateView(
      {
        lastAttemptAt: NOW,
        lastSuccessAt: null,
        lastStatus: null,
        lastError: null,
        lastTrigger: null,
        definitionCount: 0,
        sectionCounts: null,
        runningSince: NOW,
      },
      new Date(NOW.getTime() + 31 * 60_000),
    )
    expect(stale?.running).toBe(false)
    expect(promotionSyncStateView(null, NOW)).toBeNull()
  })
})
