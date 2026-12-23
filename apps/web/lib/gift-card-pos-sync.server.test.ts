import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const fn = () => vi.fn()
  return {
    prisma: {
      venue: { findFirst: fn(), findMany: fn() },
      giftCardPosEvent: { create: fn(), update: fn(), findUnique: fn(), findMany: fn() },
      giftCardPosSyncState: { create: fn(), updateMany: fn(), findUnique: fn() },
      giftCardPosSyncRun: { create: fn(), update: fn(), findMany: fn() },
      giftCard: { findMany: fn(), create: fn(), updateMany: fn() },
      customerGroup: { findFirst: fn() },
      wooOrder: { findMany: fn() },
      $transaction: fn(),
    },
    resolveSwiftPosVenue: fn(),
    resolveSwiftPosIdentity: fn(),
    fetchSwiftPosMembers: fn(),
    syncGiftCardMembership: fn(),
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('./swiftpos-source.server', () => ({
  SWIFTPOS_CONSUMER_SELECT: { id: true, name: true },
  resolveSwiftPosVenue: mocks.resolveSwiftPosVenue,
}))
vi.mock('./swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))
vi.mock('./swiftpos-members.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./swiftpos-members.server')>()
  return {
    ...actual,
    fetchSwiftPosMembers: mocks.fetchSwiftPosMembers,
  }
})
vi.mock('./customer-memberships.server', () => ({
  syncGiftCardMembership: mocks.syncGiftCardMembership,
}))

import {
  applyGiftCardPosSync,
  giftCardPosConfigReadiness,
  loadGiftCardPosSyncStatus,
  previewGiftCardPosSync,
  runScheduledGiftCardActivitySync,
} from './gift-card-pos-sync.server'
import { normaliseSwiftPosGiftCardConfig } from './swiftpos-gift-cards'
import { SwiftPosHttpError } from './swiftpos.server'

const CONFIG = normaliseSwiftPosGiftCardConfig({
  enabled: true,
  purchaseProductCodes: ['GIFTCARD'],
  redemptionMediaIds: ['30'],
  media: [{ mediaId: '30', mediaName: 'Redemption', fundingSource: 'ON_SITE' }],
})

const GIFT_CARD_GROUP = {
  swiftPosTypeActive: 3,
  swiftPosStatusActive: 1,
  swiftPosTypeRemoved: 9,
  swiftPosStatusRemoved: 0,
  swiftPosGroupCode: 0,
}

function memberRow(
  memberNumber: number,
  pointsBalance: number | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    memberNumber,
    membershipType: 3,
    membershipTypeDescription: 'GIFT CARDS',
    membershipGroup: 0,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: null,
    accountTotalSales: null,
    accountLastSale: null,
    pointsBalance,
    ...overrides,
  }
}

const NOW = new Date('2026-12-22T00:00:00.000Z') // 2026-12-22 13:00 NZDT

function venueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    name: 'VENUE V1',
    timezone: 'Pacific/Auckland',
    deletedAt: null,
    isActive: true,
    isDemo: false,
    sharingEnabled: false,
    sharingScopes: null,
    sharedSwiftPosVenueId: null,
    sharedSwiftPosVenue: null,
    swiftPosBaseUrl: 'http://swiftdosnet.local',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
    swiftPosGiftCardConfig: CONFIG,
    swiftPosLocationIds: [],
    ...overrides,
  }
}

function sourceContext(venue = venueRow()) {
  const connected = Boolean(venue.swiftPosBaseUrl)
  return {
    ok: true,
    context: {
      consumerVenueId: venue.id,
      consumerVenueName: venue.name,
      consumerTimezone: venue.timezone,
      sourceVenueId: venue.id,
      sourceVenueName: venue.name,
      shared: false,
      baseUrl: connected ? venue.swiftPosBaseUrl : null,
      connection: connected
        ? { baseUrl: venue.swiftPosBaseUrl, authMode: 'NONE', authToken: null }
        : null,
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

function vendorRow(args: {
  txn: string
  member?: number | null
  receiptDateTime?: string
  purchase?: number
  redemption?: number
  tenderId?: string
  media?: string
  inventoryCode?: string
}) {
  const lines =
    args.purchase !== undefined
      ? [
          {
            transactionNumber: Number(args.txn),
            lineCounter: 1,
            inventoryCode: args.inventoryCode ?? 'GIFTCARD',
            description: 'Gift Card',
            quantity: 1,
            salesInc: args.purchase,
            masterGroup: 5,
            masterGroupDescription: 'Gift Cards',
          },
        ]
      : []
  const tenders =
    args.redemption !== undefined
      ? [
          {
            id: Number(args.tenderId ?? '9001'),
            transactionNumber: Number(args.txn),
            mediaType: Number(args.media ?? '30'),
            mediaDescription: 'Redemption',
            amount: args.redemption,
            accountNumber: 0,
            cardPrefix: null,
            externalId: null,
          },
        ]
      : []
  return {
    transactionNumber: Number(args.txn),
    receiptNumber: 5000 + Number(args.txn),
    locationNumber: 1,
    receiptDateTime: args.receiptDateTime ?? '2026-12-21T12:00:00',
    memberNumber: args.member === undefined ? 200 : args.member,
    lines,
    tenders,
  }
}

function page(rows: unknown[], overrides: Record<string, unknown> = {}) {
  const last = rows[rows.length - 1] as { transactionNumber?: number } | undefined
  return {
    source: 'sqlserver',
    limit: 500,
    hasMore: false,
    nextCursor: last?.transactionNumber !== undefined ? String(last.transactionNumber) : null,
    rows,
    ...overrides,
  }
}

function isProductsUrl(url: URL): boolean {
  return url.pathname.endsWith('/api/products')
}

function productsJson(codes: string[] = ['GiftCard']) {
  return {
    page: 1,
    pageSize: 100,
    total: codes.length,
    totalPages: 1,
    hasMore: false,
    rows: codes.map((inventoryCode) => ({
      inventoryCode,
      description: `Product ${inventoryCode}`,
      active: 1,
      discontinued: 0,
      masterGroup: 5,
      masterGroupName: 'Gift Cards',
    })),
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERROR',
    json: async () => body,
    text: async () => text,
  } as Response
}

// ── In-memory Prisma fake (rolls back $transaction on throw) ─────────────

interface FakeState {
  venues: any[]
  events: any[]
  cards: any[]
  runs: any[]
  states: Map<string, any>
  wooOrders: any[]
  seq: number
  forceCardUpdateMiss: number
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function uniqueError(): Error & { code: string } {
  const error = new Error('Unique constraint failed') as Error & { code: string }
  error.code = 'P2002'
  return error
}

function makeFakeDb(initial: Partial<FakeState> = {}) {
  const state: FakeState = {
    venues: initial.venues ?? [venueRow()],
    events: initial.events ?? [],
    cards: initial.cards ?? [],
    runs: initial.runs ?? [],
    states: initial.states ?? new Map(),
    wooOrders: initial.wooOrders ?? [],
    seq: 100,
    forceCardUpdateMiss: initial.forceCardUpdateMiss ?? 0,
  }
  const nextId = (prefix: string) => `${prefix}-${++state.seq}`

  mocks.prisma.venue.findFirst.mockImplementation(async ({ where }: any) =>
    state.venues.find((v) => v.id === where.id && (where.deletedAt === undefined || v.deletedAt === where.deletedAt)) ?? null,
  )
  mocks.prisma.venue.findMany.mockImplementation(async () =>
    state.venues.filter((v) => v.isActive !== false && !v.isDemo && !v.deletedAt),
  )

  mocks.prisma.giftCardPosSyncState.create.mockImplementation(async ({ data }: any) => {
    if (state.states.has(data.venueId)) throw uniqueError()
    state.states.set(data.venueId, {
      id: nextId('state'),
      venueId: data.venueId,
      purchaseCursor: null,
      redemptionCursor: null,
      cursorUpdatedAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastStatus: null,
      lastError: null,
      runningSince: null,
      runningToken: null,
      runningTrigger: null,
    })
    return { id: 'state' }
  })
  mocks.prisma.giftCardPosSyncState.findUnique.mockImplementation(async ({ where }: any) => {
    const row = state.states.get(where.venueId)
    return row ? clone(row) : null
  })
  mocks.prisma.giftCardPosSyncState.updateMany.mockImplementation(async ({ where, data }: any) => {
    const row = state.states.get(where.venueId)
    if (!row) return { count: 0 }
    if (where.runningToken !== undefined && row.runningToken !== where.runningToken) {
      return { count: 0 }
    }
    if (where.OR) {
      const claimable = where.OR.some((cond: any) => {
        if (cond.runningSince === null) return row.runningSince === null
        if (cond.runningSince?.lt !== undefined) {
          return row.runningSince !== null && row.runningSince < cond.runningSince.lt
        }
        return false
      })
      if (!claimable) return { count: 0 }
    }
    Object.assign(row, data)
    return { count: 1 }
  })

  mocks.prisma.giftCardPosSyncRun.create.mockImplementation(async ({ data }: any) => {
    const row = {
      id: nextId('run'),
      fetchedRows: 0,
      eventsTotal: 0,
      applied: 0,
      skipped: 0,
      conflicts: 0,
      unmapped: 0,
      pages: 0,
      calls: 0,
      error: null,
      summary: null,
      durationMs: null,
      finishedAt: null,
      deletedAt: null,
      createdAt: data.startedAt ?? NOW,
      ...data,
    }
    state.runs.push(row)
    return { id: row.id }
  })
  mocks.prisma.giftCardPosSyncRun.update.mockImplementation(async ({ where, data }: any) => {
    const row = state.runs.find((r) => r.id === where.id)
    if (!row) throw new Error('run not found')
    Object.assign(row, data)
    return clone(row)
  })
  mocks.prisma.giftCardPosSyncRun.findMany.mockImplementation(async ({ where, take }: any) =>
    state.runs
      .filter((r) => r.venueId === where.venueId && !r.deletedAt)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, take ?? 10)
      .map((r) => clone(r)),
  )

  mocks.prisma.giftCard.findMany.mockImplementation(async ({ where }: any) =>
    state.cards
      .filter((c) => c.venueId === where.venueId && (!where.deletedAt || !c.deletedAt))
      .map((c) => clone(c)),
  )
  mocks.prisma.giftCard.create.mockImplementation(async ({ data }: any) => {
    if (state.cards.some((c) => c.venueId === data.venueId && c.number === data.number)) {
      throw uniqueError()
    }
    const row = {
      id: nextId('card'),
      venueId: data.venueId,
      number: data.number,
      status: data.status,
      amount: data.amount,
      redeemedAmount: data.redeemedAmount ?? 0,
      redeemedAt: data.redeemedAt ?? null,
      issuedAt: data.issuedAt ?? null,
      expiresAt: null,
      swiftPosMemberNumber: data.swiftPosMemberNumber ?? null,
      swiftPosReconciledAt: data.swiftPosReconciledAt ?? null,
      swiftPosReconciledSource: data.swiftPosReconciledSource ?? null,
      swiftPosReconciledBy: data.swiftPosReconciledBy ?? null,
      swiftPosPointsBalance: data.swiftPosPointsBalance ?? null,
      swiftPosBalanceSyncedAt: data.swiftPosBalanceSyncedAt ?? null,
      wooOrderId: data.wooOrderId ?? null,
      pdfPath: null,
      history: data.history ?? [],
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      ...data,
    }
    state.cards.push(row)
    return { id: row.id }
  })
  mocks.prisma.giftCard.updateMany.mockImplementation(async ({ where, data }: any) => {
    if (state.forceCardUpdateMiss > 0) {
      state.forceCardUpdateMiss -= 1
      return { count: 0 }
    }
    const row = state.cards.find(
      (c) =>
        c.id === where.id &&
        c.venueId === where.venueId &&
        (!where.deletedAt || !c.deletedAt) &&
        (where.status === undefined || c.status === where.status) &&
        (where.amount === undefined || c.amount === where.amount) &&
        (where.redeemedAmount === undefined || c.redeemedAmount === where.redeemedAmount),
    )
    if (!row) return { count: 0 }
    Object.assign(row, data)
    return { count: 1 }
  })

  mocks.prisma.giftCardPosEvent.create.mockImplementation(async ({ data }: any) => {
    if (state.events.some((e) => e.venueId === data.venueId && e.externalKey === data.externalKey)) {
      throw uniqueError()
    }
    const row = { id: nextId('event'), deletedAt: null, createdAt: NOW, ...data }
    state.events.push(row)
    return { id: row.id }
  })
  mocks.prisma.giftCardPosEvent.update.mockImplementation(async ({ where, data }: any) => {
    const row = state.events.find((e) => e.id === where.id)
    if (!row) throw new Error('event not found')
    Object.assign(row, data)
    return { id: row.id }
  })
  mocks.prisma.giftCardPosEvent.findUnique.mockImplementation(async ({ where }: any) => {
    const key = where.venueId_externalKey
    const row = state.events.find(
      (e) => e.venueId === key.venueId && e.externalKey === key.externalKey,
    )
    return row ? { id: row.id } : null
  })
  mocks.prisma.giftCardPosEvent.findMany.mockImplementation(async ({ where, take }: any) => {
    let rows = state.events.filter((e) => e.venueId === where.venueId && !e.deletedAt)
    const keys = where.externalKey?.in
    if (Array.isArray(keys)) rows = rows.filter((e) => keys.includes(e.externalKey))
    if (typeof take === 'number') rows = rows.slice(0, take)
    return rows.map((e) => clone(e))
  })
  mocks.prisma.wooOrder.findMany.mockImplementation(async () => state.wooOrders)

  mocks.prisma.$transaction.mockImplementation(async (cb: any) => {
    const snapshot: FakeState = {
      venues: clone(state.venues),
      events: clone(state.events),
      cards: clone(state.cards),
      runs: clone(state.runs),
      states: clone(state.states),
      wooOrders: clone(state.wooOrders),
      seq: state.seq,
      forceCardUpdateMiss: state.forceCardUpdateMiss,
    }
    try {
      return await cb(mocks.prisma)
    } catch (error) {
      Object.assign(state, snapshot)
      throw error
    }
  })

  return state
}

function installVendor(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
    const url = new URL(String(input))
    return handler(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function activityHandler(
  pages: { purchase?: unknown[]; redemption?: unknown[] },
  products: string[] = ['GiftCard'],
) {
  const purchaseQueue = [...(pages.purchase ?? [])]
  const redemptionQueue = [...(pages.redemption ?? [])]
  const empty = () => page([])
  return (url: URL) => {
    if (isProductsUrl(url)) return jsonResponse(productsJson(products))
    if (!url.pathname.endsWith('/api/gift-card-activity')) {
      return jsonResponse({ error: 'unexpected endpoint' }, 404)
    }
    const isRedemption = url.searchParams.has('media')
    const queue = isRedemption ? redemptionQueue : purchaseQueue
    const next = queue.shift() ?? empty()
    return jsonResponse(next)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.CRON_SECRET
  mocks.resolveSwiftPosVenue.mockImplementation(async (venueId: string) => {
    const venue = makeCurrentVenues().find((v) => v.id === venueId) ?? venueRow({ id: venueId })
    return sourceContext(venue)
  })
  // resolveSwiftPosVenue reads the same fake venue list via findUnique/findFirst
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    service: 'SwiftDOSNet',
    apiVersion: '1',
    authMode: 'none',
    build: 'main+abc1234',
    message: 'OK',
    canProceed: true,
  })
  mocks.prisma.customerGroup.findFirst.mockResolvedValue(GIFT_CARD_GROUP)
  mocks.fetchSwiftPosMembers.mockResolvedValue({
    members: [memberRow(200, null)],
    fields: { accountBalance: true, pointsBalance: true },
    fetchedAt: Date.now(),
    cached: false,
  })
  mocks.syncGiftCardMembership.mockResolvedValue(undefined)
})

let currentVenues: any[] = []
function makeCurrentVenues() {
  return currentVenues
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function withVenues(venues: any[]) {
  currentVenues = venues
  mocks.prisma.venue.findFirst.mockImplementation(async ({ where }: any) =>
    venues.find((v) => v.id === where.id && !v.deletedAt) ?? null,
  )
  mocks.prisma.venue.findMany.mockImplementation(async () =>
    venues.filter((v) => v.isActive !== false && !v.isDemo && !v.deletedAt),
  )
  mocks.resolveSwiftPosVenue.mockImplementation(async (venueId: string) => {
    const venue = venues.find((v) => v.id === venueId) ?? venueRow({ id: venueId })
    return sourceContext(venue)
  })
}

describe('giftCardPosConfigReadiness', () => {
  it('requires enabled + purchase mapping + redemption media', () => {
    expect(giftCardPosConfigReadiness(normaliseSwiftPosGiftCardConfig(null)).state).toBe('DISABLED')
    expect(
      giftCardPosConfigReadiness(
        normaliseSwiftPosGiftCardConfig({ enabled: true, purchaseProductCodes: ['A'] }),
      ).state,
    ).toBe('CONFIG_INCOMPLETE')
    expect(giftCardPosConfigReadiness(CONFIG)).toMatchObject({ ready: true, state: 'READY' })
  })
})

describe('previewGiftCardPosSync', () => {
  it('reads the feed and plans without writing ledger, cards, runs or state', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    const fetchMock = installVendor(
      activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }),
    )

    const outcome = await previewGiftCardPosSync({ venueId: 'v1', now: NOW, actor: 'BEA' })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.preview.fetch).toMatchObject({
      fetchedRows: 1,
      eventsTotal: 1,
      applied: 1,
      skipped: 0,
      conflicts: 0,
      unmapped: 0,
    })
    expect(outcome.preview.sample[0]).toMatchObject({
      kind: 'PURCHASE',
      status: 'APPLIED',
      cardNumber: '200',
      amount: 50,
    })
    expect(state.events).toHaveLength(0)
    expect(state.cards).toHaveLength(0)
    expect(state.runs).toHaveLength(0)
    expect(state.states.size).toBe(0)
    // Every vendor call is a GET; the token never appears in the URL.
    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
    }
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('token'))).toBe(true)
  })

  it('returns honest disabled / busy failures without calling the vendor', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow({ swiftPosGiftCardConfig: { enabled: false } })])
    const fetchMock = installVendor(activityHandler({}))
    const disabled = await previewGiftCardPosSync({ venueId: 'v1', now: NOW })
    expect(disabled).toMatchObject({ ok: false, status: 409, state: 'DISABLED' })
    expect(fetchMock).not.toHaveBeenCalled()

    await withVenues([venueRow()])
    makeFakeDb({
      states: new Map([
        ['v1', { venueId: 'v1', runningSince: new Date(NOW.getTime() - 60_000), runningToken: 't' }],
      ]),
    })
    const busy = await previewGiftCardPosSync({ venueId: 'v1', now: NOW })
    expect(busy).toMatchObject({ ok: false, status: 409, state: 'BUSY' })
    expect(state.events).toHaveLength(0)
  })
})

describe('applyGiftCardPosSync', () => {
  it('applies a purchase: creates the card, ledger and history, advances cursor and releases the lock', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 75)],
      fields: { accountBalance: true, pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    const fetchMock = installVendor(
      activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }),
    )

    const outcome = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      actorId: 'staff-1',
      actorName: 'BEA',
      now: NOW,
    })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run).toMatchObject({
      status: 'COMPLETE',
      trigger: 'MANUAL',
      fetchedRows: 1,
      eventsTotal: 1,
      applied: 1,
      skipped: 0,
      conflicts: 0,
      unmapped: 0,
      triggeredById: 'staff-1',
      triggeredByName: 'BEA',
    })
    expect(state.cards).toHaveLength(1)
    const created = state.cards[0]
    expect(created).toMatchObject({
      venueId: 'v1',
      number: '200',
      status: 'ISSUED',
      amount: 75,
      redeemedAmount: 0,
      swiftPosReconciledSource: 'POS_ACTIVITY',
      swiftPosPointsBalance: 75,
      swiftPosBalanceSyncedAt: NOW,
    })
    expect(Array.isArray(created.history) ? created.history.map((h: any) => h.type) : []).toContain(
      'POS_PURCHASE',
    )
    expect(state.events).toHaveLength(1)
    expect(state.events[0]).toMatchObject({
      kind: 'PURCHASE',
      status: 'APPLIED',
      externalKey: 'purchase:100:1',
      giftCardId: created.id,
      cardNumber: '200',
      amount: 50,
      runId: outcome.run.id,
    })
    const syncState = state.states.get('v1')
    expect(syncState.purchaseCursor).toBe('100')
    expect(syncState.lastStatus).toBe('COMPLETE')
    expect(syncState.runningSince).toBeNull()
    expect(syncState.runningToken).toBeNull()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
    const purchaseCall = fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .find((u) => u.pathname.endsWith('/api/gift-card-activity') && u.searchParams.has('product'))
    // The configured code is uppercased in config; the vendor filter uses the
    // exact InventoryCode casing resolved from /api/products.
    expect(purchaseCall?.searchParams.get('product')).toBe('GiftCard')
    expect(purchaseCall?.searchParams.get('limit')).toBe('500')
    expect(purchaseCall?.searchParams.get('from')).toBe('2026-09-23T00:00:00')
    expect(mocks.syncGiftCardMembership).toHaveBeenCalledWith(created.id)
  })

  it('pages with the forward cursor and refetches the 48h overlap window on later runs', async () => {
    const state = makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '90',
            redemptionCursor: '80',
            lastSuccessAt: new Date('2026-12-21T00:00:00.000Z'),
            runningSince: null,
            runningToken: null,
          },
        ],
      ]),
    })
    await withVenues([venueRow()])
    const purchasePages = [
      page([vendorRow({ txn: '95', purchase: 20 })], { hasMore: true, nextCursor: '95' }),
      page([vendorRow({ txn: '100', purchase: 30 })], { hasMore: false, nextCursor: '100' }),
      // Overlap pass returns the same 95 row again (must dedupe).
      page([vendorRow({ txn: '95', purchase: 20 })], { hasMore: false, nextCursor: '100' }),
    ]
    const fetchMock = installVendor(
      (url) => {
        if (isProductsUrl(url)) return jsonResponse(productsJson())
        if (url.searchParams.has('media')) return jsonResponse(page([]))
        return jsonResponse(purchasePages.shift() ?? page([]))
      },
    )

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('COMPLETE')
    expect(outcome.run.purchaseCursorBefore).toBe('90')
    expect(outcome.run.purchaseCursorAfter).toBe('100')
    expect(outcome.run.eventsTotal).toBe(2)
    expect(outcome.run.applied).toBe(2)
    expect(state.events).toHaveLength(2)
    expect(state.states.get('v1').purchaseCursor).toBe('100')

    const purchaseUrls = fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter(
        (u) => u.pathname.endsWith('/api/gift-card-activity') && u.searchParams.has('product'),
      )
    expect(purchaseUrls).toHaveLength(3)
    expect(purchaseUrls[0].searchParams.get('cursor')).toBe('90')
    expect(purchaseUrls[0].searchParams.get('from')).toBeNull()
    expect(purchaseUrls[1].searchParams.get('cursor')).toBe('95')
    expect(purchaseUrls[2].searchParams.get('cursor')).toBeNull()
    expect(purchaseUrls[2].searchParams.get('from')).toBe('2026-12-19T00:00:00')
    expect(purchaseUrls[2].searchParams.get('to')).toBe('2026-12-22T13:00:00')
  })

  it('is idempotent on replay via the unique ledger key (P2002 duplicate, no double apply)', async () => {
    const state = makeFakeDb({
      cards: [
        {
          id: 'card-1',
          venueId: 'v1',
          number: '200',
          status: 'ISSUED',
          amount: 50,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          expiresAt: null,
          swiftPosMemberNumber: null,
          swiftPosReconciledAt: null,
          swiftPosPointsBalance: 50,
          swiftPosBalanceSyncedAt: NOW,
          wooOrderId: null,
          history: [{ at: NOW.toISOString(), type: 'POS_PURCHASE', note: 'existing' }],
          deletedAt: null,
        },
      ],
      events: [
        {
          id: 'existing-event',
          venueId: 'v1',
          externalKey: 'purchase:100:1',
          kind: 'PURCHASE',
          status: 'APPLIED',
          deletedAt: null,
        },
      ],
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.applied).toBe(0)
    expect(outcome.run.skipped).toBe(1)
    expect(outcome.run.summary?.duplicates).toBe(1)
    expect(state.events).toHaveLength(1)
    expect(state.cards[0].history).toHaveLength(1)
    expect(state.cards[0].amount).toBe(50)
  })

  it('records a CONFLICT without touching the card when the conditional update loses a race', async () => {
    const state = makeFakeDb({
      cards: [
        {
          id: 'card-1',
          venueId: 'v1',
          number: '200',
          status: 'ISSUED',
          amount: 50,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          expiresAt: null,
          swiftPosMemberNumber: null,
          swiftPosReconciledAt: null,
          swiftPosPointsBalance: null,
          swiftPosBalanceSyncedAt: null,
          wooOrderId: null,
          history: [],
          deletedAt: null,
        },
      ],
      forceCardUpdateMiss: 1,
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.applied).toBe(0)
    expect(outcome.run.conflicts).toBe(1)
    expect(outcome.run.status).toBe('PARTIAL')
    expect(outcome.run.summary?.warnings.some((w) => w.includes('CARD_CHANGED_CONCURRENTLY'))).toBe(
      true,
    )
    expect(state.cards[0].amount).toBe(50)
    expect(state.cards[0].history).toEqual([])
    expect(state.events).toHaveLength(1)
    expect(state.events[0]).toMatchObject({
      status: 'CONFLICT',
      reason: 'CARD_CHANGED_CONCURRENTLY',
      giftCardId: 'card-1',
    })
  })

  it('keeps the failed stream cursor and marks PARTIAL when one stream fails mid-run', async () => {
    const state = makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '90',
            redemptionCursor: null,
            lastSuccessAt: new Date('2026-12-21T00:00:00.000Z'),
            runningSince: null,
            runningToken: null,
          },
        ],
      ]),
    })
    await withVenues([venueRow()])
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (url.pathname.endsWith('/api/gift-card-activity') && !url.searchParams.has('media')) {
        return jsonResponse({}, 500)
      }
      if (
        url.pathname.endsWith('/api/gift-card-activity') &&
        url.searchParams.has('media')
      ) {
        return jsonResponse(page([vendorRow({ txn: '300', redemption: 10 })]))
      }
      return jsonResponse(page([]))
    })
    // Existing card so the redemption creates no drift confusion.
    state.cards.push({
      id: 'card-1',
      venueId: 'v1',
      number: '200',
      status: 'ISSUED',
      amount: 50,
      redeemedAmount: 0,
      redeemedAt: null,
      issuedAt: null,
      expiresAt: null,
      swiftPosMemberNumber: null,
      swiftPosReconciledAt: null,
      swiftPosPointsBalance: null,
      swiftPosBalanceSyncedAt: null,
      wooOrderId: null,
      history: [],
      deletedAt: null,
    })

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('PARTIAL')
    expect(outcome.run.error).toContain('SWIFT POS STORE FAILED')
    expect(outcome.run.applied).toBe(1)
    expect(outcome.run.summary?.streamErrors).toHaveLength(1)
    const syncState = state.states.get('v1')
    expect(syncState.purchaseCursor).toBe('90')
    expect(syncState.redemptionCursor).toBe('300')
    expect(syncState.lastStatus).toBe('PARTIAL')
    expect(syncState.runningSince).toBeNull()
  })

  it('marks the run FAILED and releases the lock when the vendor endpoint is missing (404)', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    installVendor(() => jsonResponse({}, 404))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome).toMatchObject({
      ok: false,
      status: 404,
      state: 'NOT_AVAILABLE',
    })
    if (!outcome.ok) {
      expect(outcome.error).toContain('NOT AVAILABLE ON THIS SWIFTDOSNET BUILD')
      expect(outcome.error).toContain('BUILD main+abc1234')
      expect(outcome.run?.status).toBe('FAILED')
    }
    expect(state.runs).toHaveLength(1)
    expect(state.runs[0].status).toBe('FAILED')
    const syncState = state.states.get('v1')
    expect(syncState.lastStatus).toBe('FAILED')
    expect(syncState.runningSince).toBeNull()
    expect(syncState.purchaseCursor).toBeNull()
  })

  it('refuses while a fresh lock is held, and reclaims a stale lock', async () => {
    makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '10',
            redemptionCursor: null,
            lastSuccessAt: null,
            runningSince: new Date(NOW.getTime() - 5 * 60_000),
            runningToken: 'other-instance',
          },
        ],
      ]),
    })
    await withVenues([venueRow()])
    const fetchMock = installVendor(activityHandler({}))

    const busy = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'CRON', now: NOW })
    expect(busy).toMatchObject({ ok: false, status: 409, state: 'BUSY' })
    expect(fetchMock).not.toHaveBeenCalled()

    // Older than 30 min → reclaimable.
    makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '10',
            redemptionCursor: null,
            lastSuccessAt: null,
            runningSince: new Date(NOW.getTime() - 31 * 60_000),
            runningToken: 'dead-instance',
          },
        ],
      ]),
    })
    installVendor(activityHandler({}))
    const reclaimed = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'CRON', now: NOW })
    expect(reclaimed.ok).toBe(true)
  })

  it('applies redemptions chronologically and matches an explained POS final balance with no drift', async () => {
    const state = makeFakeDb({
      cards: [
        {
          id: 'card-1',
          venueId: 'v1',
          number: '200',
          status: 'ISSUED',
          amount: 50,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          expiresAt: null,
          swiftPosMemberNumber: null,
          swiftPosReconciledAt: null,
          swiftPosPointsBalance: null,
          swiftPosBalanceSyncedAt: null,
          wooOrderId: null,
          history: [],
          deletedAt: null,
        },
      ],
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 15)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(
      activityHandler({
        redemption: [
          page([
            vendorRow({ txn: '400', redemption: 20 }),
            vendorRow({ txn: '401', redemption: 15, tenderId: '9002' }),
          ]),
        ],
      }),
    )

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('COMPLETE')
    expect(outcome.run.applied).toBe(2)
    expect(outcome.run.conflicts).toBe(0)
    expect(state.cards[0]).toMatchObject({
      amount: 50,
      redeemedAmount: 35,
      status: 'ISSUED',
      swiftPosPointsBalance: 15,
    })
    expect(state.events.every((e) => e.status === 'APPLIED' && e.reason !== 'BALANCE_DRIFT')).toBe(
      true,
    )
    expect(outcome.run.summary?.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(outcome.run.summary?.drift).toEqual([])
    expect((state.cards[0].history as any[]).map((h) => h.type)).toEqual([
      'POS_REDEMPTION',
      'POS_REDEMPTION',
    ])
  })

  it('mirrors over-redemption as a negative balance with warnings and no false drift', async () => {
    const state = makeFakeDb({
      cards: [
        {
          id: 'card-1',
          venueId: 'v1',
          number: '200',
          status: 'ISSUED',
          amount: 50,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          expiresAt: null,
          swiftPosMemberNumber: null,
          swiftPosReconciledAt: null,
          swiftPosPointsBalance: null,
          swiftPosBalanceSyncedAt: null,
          wooOrderId: null,
          history: [],
          deletedAt: null,
        },
      ],
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, -30)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(
      activityHandler({ redemption: [page([vendorRow({ txn: '400', redemption: 80 })])] }),
    )

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('COMPLETE')
    expect(state.cards[0]).toMatchObject({
      amount: 50,
      redeemedAmount: 80,
      status: 'REDEEMED',
      swiftPosPointsBalance: -30,
    })
    expect(state.events[0]).toMatchObject({ status: 'APPLIED', reason: 'OVER_REDEEM' })
    expect(outcome.run.summary?.warnings.join(' ')).toContain('OVER-REDEEMED')
    expect(outcome.run.summary?.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
  })

  it('applies with a warning when the build omits pointsBalance (membership scope still verified)', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, null)],
      fields: { accountBalance: true, pointsBalance: false },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 40 })])] }))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('COMPLETE')
    expect(outcome.run.applied).toBe(1)
    expect(outcome.run.summary?.membersWarning).toContain('POS POINTS BALANCE NOT PROVIDED')
    expect(outcome.run.summary?.drift).toEqual([])
    expect(state.cards[0].amount).toBe(40)
  })

  it('fails closed when /api/members is unavailable: nothing applied and cursors unchanged', async () => {
    const state = makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '90',
            redemptionCursor: '80',
            lastSuccessAt: new Date('2026-12-21T00:00:00.000Z'),
            runningSince: null,
            runningToken: null,
          },
        ],
      ]),
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockRejectedValue(new Error('members down'))
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 40 })])] }))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome).toMatchObject({
      ok: false,
      status: 502,
      state: 'MEMBERS_UNAVAILABLE',
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.error).toContain('CANNOT VERIFY GIFT-CARD MEMBERSHIP')
    expect(outcome.run?.status).toBe('FAILED')
    expect(state.cards).toHaveLength(0)
    expect(state.events).toHaveLength(0)
    expect(state.runs).toHaveLength(1)
    expect(state.runs[0].status).toBe('FAILED')
    const syncState = state.states.get('v1')
    expect(syncState.purchaseCursor).toBe('90')
    expect(syncState.redemptionCursor).toBe('80')
    expect(syncState.lastStatus).toBe('FAILED')
    expect(syncState.runningSince).toBeNull()
  })

  it('fails closed on a /api/members auth failure without applying', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockRejectedValue(new SwiftPosHttpError(401, 'unauthorised'))
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 40 })])] }))

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome).toMatchObject({
      ok: false,
      status: 502,
      state: 'MEMBERS_UNAVAILABLE',
      authFailed: true,
    })
    expect(state.cards).toHaveLength(0)
    expect(state.events).toHaveLength(0)
    expect(state.states.get('v1').purchaseCursor).toBeNull()
  })

  it('fails closed in PREVIEW when /api/members is unavailable (writes nothing)', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockRejectedValue(new Error('members down'))
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 40 })])] }))

    const outcome = await previewGiftCardPosSync({ venueId: 'v1', now: NOW, actor: 'BEA' })
    expect(outcome).toMatchObject({
      ok: false,
      status: 502,
      state: 'MEMBERS_UNAVAILABLE',
    })
    expect(state.cards).toHaveLength(0)
    expect(state.events).toHaveLength(0)
    expect(state.runs).toHaveLength(0)
    expect(state.states.size).toBe(0)
  })

  it('stops at the page cap, persists the cursor and marks the run PARTIAL', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    const purchasePages = Array.from({ length: 200 }, (_, index) => {
      const txn = String(index + 1)
      return page([vendorRow({ txn, purchase: 1 })], { hasMore: true, nextCursor: txn })
    })
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (url.searchParams.has('media')) return jsonResponse(page([]))
      return jsonResponse(purchasePages.shift() ?? page([]))
    })

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('PARTIAL')
    expect(outcome.run.pages).toBe(201) // 200 capped purchase pages + 1 empty redemption page
    expect(outcome.run.summary?.purchasePages).toBe(200)
    expect(outcome.run.summary?.purchaseCapReached).toBe(true)
    expect(outcome.run.purchaseCursorAfter).toBe('200')
    expect(outcome.run.summary?.purchaseCapReached).toBe(true)
    expect(outcome.run.eventsTotal).toBe(200)
    expect(state.states.get('v1').purchaseCursor).toBe('200')
    expect(state.states.get('v1').runningSince).toBeNull()
  })

  it('refuses disabled or not-connected venues before claiming the lock', async () => {
    makeFakeDb()
    await withVenues([venueRow({ swiftPosGiftCardConfig: { enabled: false } })])
    const fetchMock = installVendor(activityHandler({}))
    const disabled = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(disabled).toMatchObject({ ok: false, status: 409, state: 'DISABLED' })
    expect(fetchMock).not.toHaveBeenCalled()

    await withVenues([venueRow({ swiftPosBaseUrl: null })])
    const notConnected = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(notConnected).toMatchObject({ ok: false, status: 409, state: 'NOT_CONNECTED' })
  })
})

describe('applyGiftCardPosSync — reviewer fixes (#595)', () => {
  it('excludes replayed events before planning: replay + new redemption on the same card across runs', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    let purchasePage: unknown = page([vendorRow({ txn: '100', purchase: 50 })])
    let redemptionPage: unknown = page([])
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      return jsonResponse(url.searchParams.has('media') ? redemptionPage : purchasePage)
    })

    const first = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.run).toMatchObject({ status: 'COMPLETE', applied: 1, conflicts: 0 })
    expect(state.cards[0]).toMatchObject({ amount: 50, redeemedAmount: 0, status: 'ISSUED' })

    // Second run: the same purchase is refetched (overlap/cursor replay) plus
    // a genuinely new redemption on that card; POS final balance 40.
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 40)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    purchasePage = page([vendorRow({ txn: '100', purchase: 50 })])
    redemptionPage = page([vendorRow({ txn: '200', redemption: 10 })])

    const second = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      now: new Date(NOW.getTime() + 60_000),
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.run).toMatchObject({
      status: 'COMPLETE',
      applied: 1,
      conflicts: 0,
    })
    expect(second.run.skipped).toBe(1)
    expect(second.run.summary?.duplicates).toBe(1)
    expect(second.run.summary?.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(second.run.summary?.warnings.filter((w) => w.includes('CONFLICT'))).toEqual([])
    expect(state.cards[0]).toMatchObject({
      amount: 50,
      redeemedAmount: 10,
      status: 'ISSUED',
      swiftPosPointsBalance: 40,
    })
    expect(state.events).toHaveLength(2)
    expect(state.events.map((e) => e.status)).toEqual(['APPLIED', 'APPLIED'])
    expect(state.events.map((e) => e.externalKey)).toEqual([
      'purchase:100:1',
      'redemption:200:9001',
    ])
  })

  it('replay + new purchase on the same card reaches the POS balance without conflict', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    let purchasePage: unknown = page([vendorRow({ txn: '100', purchase: 50 })])
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      return jsonResponse(url.searchParams.has('media') ? page([]) : purchasePage)
    })
    const first = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(first.ok).toBe(true)

    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 70)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    purchasePage = page([
      vendorRow({ txn: '100', purchase: 50 }),
      vendorRow({ txn: '101', purchase: 20 }),
    ])

    const second = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      now: new Date(NOW.getTime() + 60_000),
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.run).toMatchObject({ status: 'COMPLETE', applied: 1, conflicts: 0 })
    expect(second.run.skipped).toBe(1)
    expect(second.run.summary?.duplicates).toBe(1)
    expect(second.run.summary?.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(state.cards[0]).toMatchObject({
      amount: 70,
      redeemedAmount: 0,
      status: 'ISSUED',
    })
    expect(state.events.map((e) => e.externalKey)).toEqual(['purchase:100:1', 'purchase:101:1'])
  })

  it('preview after a sync shows only genuinely new events (duplicates counted, no writes)', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    let purchasePage: unknown = page([vendorRow({ txn: '100', purchase: 50 })])
    let redemptionPage: unknown = page([])
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      return jsonResponse(url.searchParams.has('media') ? redemptionPage : purchasePage)
    })
    const first = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(first.ok).toBe(true)

    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 40)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    purchasePage = page([vendorRow({ txn: '100', purchase: 50 })])
    redemptionPage = page([vendorRow({ txn: '200', redemption: 10 })])

    const preview = await previewGiftCardPosSync({
      venueId: 'v1',
      now: new Date(NOW.getTime() + 60_000),
      actor: 'BEA',
    })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.preview.fetch).toMatchObject({
      eventsTotal: 1,
      duplicates: 1,
      applied: 1,
      skipped: 0,
      conflicts: 0,
    })
    expect(preview.preview.sample).toHaveLength(1)
    expect(preview.preview.sample[0].externalKey).toBe('redemption:200:9001')
    expect(preview.preview.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(preview.preview.drift).toEqual([])
    // Preview wrote nothing.
    expect(state.events).toHaveLength(1)
    expect(state.cards).toHaveLength(1)
    expect(state.runs).toHaveLength(1)
  })

  it('replay-only re-run is COMPLETE (not PARTIAL) with duplicates accounted', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 50)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(
      activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }),
    )
    const first = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(state.events).toHaveLength(1)

    // Same feed again (plus the overlap refetch): everything is already in the
    // ledger, so the planner gets zero events and the run completes cleanly.
    installVendor(
      activityHandler({
        purchase: [
          page([vendorRow({ txn: '100', purchase: 50 })]),
          page([vendorRow({ txn: '100', purchase: 50 })]),
        ],
      }),
    )
    const second = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      now: new Date(NOW.getTime() + 60_000),
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.run).toMatchObject({
      status: 'COMPLETE',
      error: null,
      applied: 0,
      conflicts: 0,
      skipped: 1,
    })
    expect(second.run.eventsTotal).toBe(0)
    expect(second.run.summary?.duplicates).toBe(1)
    expect(state.events).toHaveLength(1)
    expect(state.states.get('v1').lastStatus).toBe('COMPLETE')
  })

  it('does not invent a cursor when nextCursor is absent', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    installVendor(
      activityHandler({
        purchase: [page([vendorRow({ txn: '100', purchase: 50 })], { nextCursor: null })],
      }),
    )
    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('COMPLETE')
    expect(outcome.run.applied).toBe(1)
    expect(outcome.run.purchaseCursorAfter).toBeNull()
    expect(state.states.get('v1').purchaseCursor).toBeNull()
    expect(state.events).toHaveLength(1)
  })

  it('applies purchase + redemption on an existing card in one run and matches the final POS balance', async () => {
    const state = makeFakeDb({
      cards: [
        {
          id: 'card-1',
          venueId: 'v1',
          number: '200',
          status: 'ISSUED',
          amount: 50,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          expiresAt: null,
          swiftPosMemberNumber: null,
          swiftPosReconciledAt: null,
          swiftPosPointsBalance: null,
          swiftPosBalanceSyncedAt: null,
          wooOrderId: null,
          history: [],
          deletedAt: null,
        },
      ],
    })
    await withVenues([venueRow()])
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [memberRow(200, 80)],
      fields: { pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(
      activityHandler({
        purchase: [
          page([
            vendorRow({
              txn: '100',
              purchase: 50,
              receiptDateTime: '2026-12-21T10:00:00',
            }),
          ]),
        ],
        redemption: [
          page([
            vendorRow({
              txn: '101',
              redemption: 20,
              receiptDateTime: '2026-12-21T11:00:00',
            }),
          ]),
        ],
      }),
    )

    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run).toMatchObject({ status: 'COMPLETE', applied: 2, conflicts: 0 })
    expect(outcome.run.summary?.warnings.filter((w) => w.includes('RECONCILED'))).toEqual([])
    expect(outcome.run.summary?.drift).toEqual([])
    expect(state.cards[0]).toMatchObject({
      amount: 100,
      redeemedAmount: 20,
      status: 'ISSUED',
      swiftPosPointsBalance: 80,
    })
    expect((state.cards[0].history as any[]).map((h) => h.type)).toEqual([
      'POS_PURCHASE',
      'POS_REDEMPTION',
    ])
  })

  it('resolves exact product casing from /api/products and falls back safely when unresolved', async () => {
    const state = makeFakeDb()
    const config = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['giftcard50'],
      redemptionMediaIds: ['30'],
      media: [{ mediaId: '30', fundingSource: 'ON_SITE' }],
    })
    await withVenues([venueRow({ swiftPosGiftCardConfig: config })])
    const fetchMock = installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson(['GiftCard50']))
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      if (url.searchParams.has('media')) return jsonResponse(page([]))
      return jsonResponse(
        page([vendorRow({ txn: '100', purchase: 50, inventoryCode: 'GiftCard50' })]),
      )
    })

    const applied = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.run.applied).toBe(1)
    const purchaseUrl = fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .find(
        (u) =>
          u.pathname.endsWith('/api/gift-card-activity') && u.searchParams.has('product'),
      )
    expect(purchaseUrl?.searchParams.get('product')).toBe('GiftCard50')
    expect(state.events).toHaveLength(1)
    expect(state.events[0].externalKey).toBe('purchase:100:1')

    // Unresolved code → omit the product filter entirely, but the local
    // classifier still matches the row case-insensitively.
    const state2 = makeFakeDb()
    await withVenues([venueRow({ swiftPosGiftCardConfig: config })])
    const fetchMock2 = installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson(['SomethingElse']))
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      if (url.searchParams.has('media')) return jsonResponse(page([]))
      return jsonResponse(
        page([vendorRow({ txn: '100', purchase: 50, inventoryCode: 'GiftCard50' })]),
      )
    })
    const fallback = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(fallback.ok).toBe(true)
    if (!fallback.ok) return
    expect(fallback.run.applied).toBe(1)
    expect(fallback.run.summary?.warnings.join(' ')).toContain('PRODUCT FILTER OMITTED')
    const activityUrls = fetchMock2.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((u) => u.pathname.endsWith('/api/gift-card-activity'))
    expect(activityUrls.length).toBeGreaterThan(0)
    expect(activityUrls.every((u) => !u.searchParams.has('product'))).toBe(true)
    expect(state2.events).toHaveLength(1)
  })

  it('omits the product filter when master groups are also mapped (receipt-level AND)', async () => {
    const state = makeFakeDb()
    const config = normaliseSwiftPosGiftCardConfig({
      enabled: true,
      purchaseProductCodes: ['GIFTCARD'],
      purchaseMasterGroups: ['5'],
      redemptionMediaIds: ['30'],
      media: [{ mediaId: '30', fundingSource: 'ON_SITE' }],
    })
    await withVenues([venueRow({ swiftPosGiftCardConfig: config })])
    const fetchMock = installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson(['GiftCard']))
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      if (url.searchParams.has('media')) return jsonResponse(page([]))
      return jsonResponse(page([vendorRow({ txn: '100', purchase: 50 })]))
    })
    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.applied).toBe(1)
    expect(outcome.run.summary?.warnings.join(' ')).toContain('MASTER GROUPS ALSO MAPPED')
    const activityUrls = fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((u) => u.pathname.endsWith('/api/gift-card-activity'))
    expect(
      activityUrls.every((u) => !u.searchParams.has('product') && !u.searchParams.has('masterGroup')),
    ).toBe(true)
    expect(state.events).toHaveLength(1)
  })

  it('stops on a stuck cursor page with a clear error instead of reporting COMPLETE', async () => {
    const state = makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '100',
            redemptionCursor: null,
            lastSuccessAt: null,
            runningSince: null,
            runningToken: null,
          },
        ],
      ]),
    })
    await withVenues([venueRow()])
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (!url.pathname.endsWith('/api/gift-card-activity')) return jsonResponse({}, 404)
      if (url.searchParams.has('media')) return jsonResponse(page([]))
      return jsonResponse(
        page([vendorRow({ txn: '101', purchase: 10 })], { hasMore: true, nextCursor: '100' }),
      )
    })
    const outcome = await applyGiftCardPosSync({ venueId: 'v1', trigger: 'MANUAL', now: NOW })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run.status).toBe('PARTIAL')
    expect(outcome.run.error).toContain('STUCK GIFT-CARD ACTIVITY CURSOR')
    expect(state.states.get('v1').purchaseCursor).toBe('100')
    expect(state.states.get('v1').runningSince).toBeNull()
  })
})

describe('applyGiftCardPosSync — membership scope (#603)', () => {
  function scopeActivity() {
    return activityHandler({
      purchase: [
        page([
          vendorRow({ txn: '100', member: 200, purchase: 50 }),
          vendorRow({ txn: '101', member: 3000, purchase: 50 }),
          vendorRow({ txn: '102', member: 201, purchase: 50 }),
          vendorRow({ txn: '103', member: 995, purchase: 50 }),
        ]),
      ],
    })
  }

  async function configureScopedMembers() {
    mocks.prisma.customerGroup.findFirst.mockResolvedValue(GIFT_CARD_GROUP)
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [
        memberRow(200, 50),
        memberRow(3000, 50, {
          membershipType: 5,
          membershipTypeDescription: 'EVENT ROOMS',
          membershipGroup: 0,
        }),
        memberRow(201, 50, {
          membershipGroup: 1,
          membershipGroupDescription: 'RAYC',
        }),
      ],
      fields: { accountBalance: true, pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
  }

  it('only applies activity for mapped gift-card members and skips other types, groups and unknown numbers', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    await configureScopedMembers()
    installVendor(scopeActivity())

    const outcome = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      now: NOW,
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run).toMatchObject({
      status: 'COMPLETE',
      eventsTotal: 4,
      applied: 1,
      skipped: 3,
      conflicts: 0,
      unmapped: 0,
    })
    expect(mocks.prisma.customerGroup.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', slug: 'gift-cards', deletedAt: null },
      select: expect.objectContaining({ swiftPosGroupCode: true }),
    })
    expect(state.cards.map((card) => card.number)).toEqual(['200'])
    expect(state.cards[0].history.map((h: any) => h.type)).toEqual(['POS_PURCHASE'])
    expect(state.events).toHaveLength(4)
    const byKey = new Map(state.events.map((event: any) => [event.externalKey, event]))
    expect(byKey.get('purchase:100:1')).toMatchObject({
      status: 'APPLIED',
      cardNumber: '200',
      giftCardId: state.cards[0].id,
    })
    for (const key of ['purchase:101:1', 'purchase:102:1', 'purchase:103:1']) {
      expect(byKey.get(key)).toMatchObject({
        status: 'SKIPPED',
        reason: 'NOT_GIFT_CARD_MEMBER',
        cardNumber: null,
        giftCardId: null,
      })
    }
  })

  it('previews the same membership-scope skips and writes nothing', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    await configureScopedMembers()
    installVendor(scopeActivity())

    const outcome = await previewGiftCardPosSync({ venueId: 'v1', now: NOW, actor: 'BEA' })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.preview.fetch).toMatchObject({
      eventsTotal: 4,
      applied: 1,
      skipped: 3,
      conflicts: 0,
      unmapped: 0,
    })
    const applied = outcome.preview.sample.filter((sample) => sample.status === 'APPLIED')
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ cardNumber: '200' })
    const skipped = outcome.preview.sample.filter((sample) => sample.status === 'SKIPPED')
    expect(skipped).toHaveLength(3)
    expect(
      skipped.every(
        (sample) => sample.reason === 'NOT_GIFT_CARD_MEMBER' && sample.cardNumber === null,
      ),
    ).toBe(true)
    expect(state.events).toHaveLength(0)
    expect(state.cards).toHaveLength(0)
    expect(state.runs).toHaveLength(0)
    expect(state.states.size).toBe(0)
  })

  it('uses type-only scope when the GIFT CARDS mapping has no group code', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...GIFT_CARD_GROUP,
      swiftPosGroupCode: null,
    })
    mocks.fetchSwiftPosMembers.mockResolvedValue({
      members: [
        memberRow(200, 50, { membershipGroup: 1, membershipGroupDescription: 'RAYC' }),
        memberRow(3000, 50, { membershipType: 5, membershipGroup: 0 }),
      ],
      fields: { accountBalance: true, pointsBalance: true },
      fetchedAt: Date.now(),
      cached: false,
    })
    installVendor(
      activityHandler({
        purchase: [
          page([
            vendorRow({ txn: '100', member: 200, purchase: 50 }),
            vendorRow({ txn: '101', member: 3000, purchase: 50 }),
          ]),
        ],
      }),
    )

    const outcome = await applyGiftCardPosSync({
      venueId: 'v1',
      trigger: 'MANUAL',
      now: NOW,
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.run).toMatchObject({ applied: 1, skipped: 1, conflicts: 0 })
    expect(state.cards.map((card) => card.number)).toEqual(['200'])
    expect(state.events.find((event: any) => event.externalKey === 'purchase:101:1')).toMatchObject({
      status: 'SKIPPED',
      reason: 'NOT_GIFT_CARD_MEMBER',
      giftCardId: null,
    })
  })
})

describe('runScheduledGiftCardActivitySync', () => {
  it('self-gates once per venue-local day after the sales pull time, and force bypasses the gate', async () => {
    const state = makeFakeDb()
    await withVenues([venueRow()])
    installVendor(activityHandler({ purchase: [page([vendorRow({ txn: '100', purchase: 50 })])] }))

    // 05:00 NZDT (before 06:05 pull time) → skipped, no fetch.
    const tooEarly = await runScheduledGiftCardActivitySync({
      now: new Date('2026-12-21T16:00:00.000Z'),
    })
    expect(tooEarly[0]).toMatchObject({ venueId: 'v1', status: 'SKIPPED' })
    expect(tooEarly[0].reason).toContain('NOT DUE YET')

    const first = await runScheduledGiftCardActivitySync({ now: NOW })
    expect(first[0].status).toBe('COMPLETE')
    expect(state.runs).toHaveLength(1)

    const again = await runScheduledGiftCardActivitySync({ now: NOW })
    expect(again[0]).toMatchObject({ status: 'SKIPPED', reason: 'ALREADY RUN TODAY' })
    expect(state.runs).toHaveLength(1)

    const forced = await runScheduledGiftCardActivitySync({ now: NOW, force: true })
    expect(forced[0].status).toBe('COMPLETE')
    expect(state.runs).toHaveLength(2)
    // Replay is idempotent.
    expect(state.events).toHaveLength(1)
  })

  it('returns [] when no venue has an enabled mapping and isolates venue failures', async () => {
    makeFakeDb()
    await withVenues([venueRow({ swiftPosGiftCardConfig: { enabled: false } })])
    expect(await runScheduledGiftCardActivitySync({ now: NOW })).toEqual([])

    currentVenues = [
      venueRow({ id: 'v1', name: 'BAD' }),
      venueRow({ id: 'v2', name: 'GOOD', swing: true }),
    ]
    const state = makeFakeDb()
    state.venues = clone(currentVenues)
    await withVenues(currentVenues)
    installVendor((url) => {
      if (isProductsUrl(url)) return jsonResponse(productsJson())
      if (url.pathname.endsWith('/api/gift-card-activity') && !url.searchParams.has('media')) {
        // Venue 1's feed fails on the purchase stream; venue 2 succeeds.
        return url.toString().includes('fail') ? jsonResponse({}, 500) : jsonResponse(page([]))
      }
      return jsonResponse(page([]))
    })
    // Make venue v1 blow up in the resolver; v2 runs normally.
    mocks.resolveSwiftPosVenue.mockImplementation(async (venueId: string) => {
      if (venueId === 'v1') return { ok: false, status: 409, error: 'BROKEN SHARE' }
      return sourceContext(venueRow({ id: 'v2' }))
    })
    const rows = await runScheduledGiftCardActivitySync({ now: NOW })
    expect(rows.find((r) => r.venueId === 'v1')?.status).toBe('FAILED')
    expect(rows.find((r) => r.venueId === 'v2')?.status).toBe('COMPLETE')
  })
})

describe('loadGiftCardPosSyncStatus', () => {
  it('returns persisted state, last run counts, unmapped/drift summary and sanitised recent events', async () => {
    makeFakeDb({
      states: new Map([
        [
          'v1',
          {
            venueId: 'v1',
            purchaseCursor: '100',
            redemptionCursor: '200',
            cursorUpdatedAt: NOW,
            lastAttemptAt: NOW,
            lastSuccessAt: NOW,
            lastStatus: 'COMPLETE',
            lastError: null,
            runningSince: null,
            runningToken: null,
            runningTrigger: null,
          },
        ],
      ]),
      runs: [
        {
          id: 'run-1',
          venueId: 'v1',
          trigger: 'CRON',
          status: 'COMPLETE',
          fetchedRows: 2,
          eventsTotal: 2,
          applied: 1,
          skipped: 1,
          conflicts: 0,
          unmapped: 1,
          pages: 1,
          calls: 2,
          windowFrom: NOW,
          windowTo: NOW,
          purchaseCursorBefore: null,
          purchaseCursorAfter: '100',
          redemptionCursorBefore: null,
          redemptionCursorAfter: null,
          error: null,
          triggeredById: null,
          triggeredByName: null,
          durationMs: 50,
          startedAt: NOW,
          finishedAt: NOW,
          deletedAt: null,
          createdAt: NOW,
          summary: {
            unmapped: [
              {
                mediaType: '30',
                mediaDescription: 'Redemption',
                events: 1,
                amount: 30,
                sampleTransactions: ['100'],
              },
            ],
            drift: [
              {
                cardId: 'card-1',
                number: '200',
                memberNumber: 200,
                localBalance: 20,
                posBalance: 25,
                delta: -5,
                negativeBalance: false,
              },
            ],
            warnings: ['CARD #200 BALANCE DIFFERS'],
            duplicates: 0,
            membersWarning: null,
            streamErrors: [],
            purchasePages: 1,
            purchaseCalls: 1,
            purchaseCapReached: false,
            redemptionPages: 0,
            redemptionCalls: 1,
            redemptionCapReached: false,
          },
        },
      ],
      events: [
        {
          id: 'e1',
          venueId: 'v1',
          externalKey: 'purchase:100:1',
          kind: 'PURCHASE',
          status: 'APPLIED',
          reason: null,
          occurredAt: NOW,
          transactionNumber: '100',
          receiptNumber: '5100',
          cardNumber: '200',
          giftCardId: 'card-1',
          amount: 50,
          fundingSource: null,
          fundingLabel: null,
          mediaType: null,
          mediaDescription: null,
          productCode: 'GIFTCARD',
          productDescription: 'Gift Card',
          createdAt: NOW,
          deletedAt: null,
        },
      ],
      venues: [venueRow()],
    })
    await withVenues([venueRow()])

    const status = await loadGiftCardPosSyncStatus('v1')
    expect(status).not.toBeNull()
    expect(status).toMatchObject({
      venueId: 'v1',
      state: 'READY',
      connected: true,
    })
    expect(status?.lastRun).toMatchObject({
      status: 'COMPLETE',
      applied: 1,
      skipped: 1,
      unmapped: 1,
    })
    expect(status?.unmapped[0].mediaType).toBe('30')
    expect(status?.drift[0].delta).toBe(-5)
    expect(status?.warnings).toEqual(['CARD #200 BALANCE DIFFERS'])
    expect(status?.recentEvents[0]).toMatchObject({
      externalKey: 'purchase:100:1',
      cardNumber: '200',
    })
    expect(status?.persistence).toMatchObject({
      purchaseCursor: '100',
      redemptionCursor: '200',
      lastStatus: 'COMPLETE',
      running: false,
    })
  })

  it('reports honest disabled and not-connected states without calling the vendor', async () => {
    const fetchMock = installVendor(activityHandler({}))
    makeFakeDb({ venues: [venueRow({ swiftPosGiftCardConfig: { enabled: false } })] })
    await withVenues([venueRow({ swiftPosGiftCardConfig: { enabled: false } })])
    const disabled = await loadGiftCardPosSyncStatus('v1')
    expect(disabled?.state).toBe('DISABLED')
    expect(disabled?.config.ready).toBe(false)

    makeFakeDb({ venues: [venueRow({ swiftPosBaseUrl: null })] })
    await withVenues([venueRow({ swiftPosBaseUrl: null })])
    const disconnected = await loadGiftCardPosSyncStatus('v1')
    expect(disconnected?.state).toBe('NOT_CONNECTED')
    expect(disconnected?.connected).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // Mapping readiness takes precedence over connection state: a disabled
    // venue with no base URL still reports DISABLED (not NOT_CONNECTED).
    makeFakeDb({
      venues: [venueRow({ swiftPosBaseUrl: null, swiftPosGiftCardConfig: { enabled: false } })],
    })
    await withVenues([
      venueRow({ swiftPosBaseUrl: null, swiftPosGiftCardConfig: { enabled: false } }),
    ])
    const disabledOffline = await loadGiftCardPosSyncStatus('v1')
    expect(disabledOffline?.state).toBe('DISABLED')
  })
})
