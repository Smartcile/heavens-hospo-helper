import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn() },
    feedbackConnector: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    feedbackItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    syncLog: { create: vi.fn() },
  },
  logSync: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/sync-log', () => ({ logSync: mocks.logSync }))

import {
  GOOGLE_BUSINESS_SCOPE,
  GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_REVIEWS_MAX_PAGES,
  GOOGLE_REVIEWS_PAGE_SIZE,
} from '@/lib/feedback-google-api'
import { decryptSecret, encryptSecret } from '@/lib/secret-encryption.server'
import { runFeedbackSyncAll, syncFeedbackConnector } from './feedback-sync.server'
import {
  DISHCULT_CHALLENGE_FIXTURE,
  DISHCULT_JSON_FIXTURE,
  DISHCULT_LAYOUT_FIXTURE,
  DISHCULT_PAGE_URL,
  GOOGLE_HTML_FIXTURE,
  GOOGLE_PAGE_URL,
} from './__fixtures__/feedback-connectors'

const NOW = new Date('2026-12-21T20:00:00Z') // 2026-12-22 09:00 NZDT

const DISHCULT_CONNECTOR = {
  id: 'c1',
  venueId: 'v1',
  source: 'DISHCULT',
  config: { url: DISHCULT_PAGE_URL },
  isEnabled: true,
  lastAttemptAt: null as Date | null,
  lastSyncAt: null as Date | null,
  lastStatus: null as string | null,
  lastError: null as string | null,
  lastResult: null as unknown,
  consecutiveFailures: 0,
  nextAttemptAt: null as Date | null,
  deletedAt: null as Date | null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
  venue: { timezone: 'Pacific/Auckland' },
}

const GOOGLE_CONNECTOR = {
  ...DISHCULT_CONNECTOR,
  id: 'c2',
  source: 'GOOGLE',
  config: { url: GOOGLE_PAGE_URL },
}

function okFetch(body: string, status = 200, headers: Record<string, string> = {}) {
  return vi.fn(async () => new Response(body, { status, headers }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.venue.findMany.mockResolvedValue([{ id: 'v1' }])
  mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({ ...DISHCULT_CONNECTOR })
  mocks.prisma.feedbackConnector.findMany.mockResolvedValue([DISHCULT_CONNECTOR])
  mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.feedbackConnector.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...DISHCULT_CONNECTOR,
    ...data,
  }))
  mocks.prisma.feedbackItem.findMany.mockResolvedValue([])
  mocks.prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: `f-${String(data.idempotencyKey)}`,
    ...data,
  }))
  mocks.logSync.mockResolvedValue(undefined)
})

describe('syncFeedbackConnector — insert-only idempotency', () => {
  it('creates new reviews, logs SUCCESS, and skips everything on a second run', async () => {
    const row = { ...DISHCULT_CONNECTOR }
    const stored: { idempotencyKey: string }[] = []
    mocks.prisma.feedbackConnector.findUnique.mockImplementation(async () => ({ ...row }))
    mocks.prisma.feedbackConnector.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(row, data)
      return { ...row }
    })
    mocks.prisma.feedbackItem.findMany.mockImplementation(async () => stored.map((entry) => ({ ...entry })))
    mocks.prisma.feedbackItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      stored.push({ idempotencyKey: String(data.idempotencyKey) })
      return { id: `f-${stored.length}`, ...data }
    })
    const fetchImpl = okFetch(DISHCULT_JSON_FIXTURE)

    const first = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(first).toMatchObject({
      status: 'SUCCESS',
      fetched: 2,
      created: 2,
      skipped: 0,
      warnings: 0,
      consecutiveFailures: 0,
      lastSyncAt: NOW.toISOString(),
      nextAttemptAt: '2026-12-22T11:00:00.000Z',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(2)

    const createdData = mocks.prisma.feedbackItem.create.mock.calls[0][0].data as Record<string, unknown>
    expect(createdData).toMatchObject({
      venueId: 'v1',
      source: 'DISHCULT',
      externalId: 'dc-101',
      idempotencyKey: 'DISHCULT:ext:dc-101',
      authorLabel: 'Jane Doe',
      rating: 4.5,
      ratingScale: 5,
      body: 'Lovely view and fresh fish.',
      status: 'NEW',
      riskFlag: false,
      riskReason: null,
      receivedAt: new Date('2026-12-01T00:00:00.000Z'),
      subscores: { food: 4.5, service: 5, ambience: 4 },
    })
    expect(createdData.customerId).toBeUndefined()
    expect(createdData.bookingId).toBeUndefined()
    expect(createdData.eventId).toBeUndefined()
    expect(createdData.wooOrderId).toBeUndefined()
    expect(createdData.history).toEqual([
      expect.objectContaining({ type: 'IMPORTED', note: expect.stringContaining('DISHCULT') }),
    ])
    expect(createdData.payload).toMatchObject({ id: 'dc-101', rating: '4.5' })
    expect(JSON.stringify(createdData.payload).length).toBeLessThanOrEqual(4000)

    const connectorUpdate = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(connectorUpdate).toMatchObject({
      lastStatus: 'SUCCESS',
      lastError: null,
      lastResult: { fetched: 2, created: 2, skipped: 0, warnings: 0 },
      consecutiveFailures: 0,
    })
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        direction: 'PULL',
        entity: 'FEEDBACK',
        status: 'SUCCESS',
        externalId: 'DISHCULT',
        detail: expect.objectContaining({ fetched: 2, created: 2, skipped: 0, warnings: 0 }),
      }),
    )
    const logArg = mocks.logSync.mock.calls[0][0] as { message: string; detail: unknown }
    expect(logArg.message).not.toContain('Lovely view')
    expect(logArg.message).not.toContain('Jane')
    expect(JSON.stringify(logArg.detail)).not.toContain('Lovely view')

    const second = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, force: true, fetchImpl })
    expect(second).toMatchObject({ status: 'SUCCESS', fetched: 2, created: 0, skipped: 2, warnings: 0 })
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('creates a rating-only review with an empty body and skips one with neither text nor rating', async () => {
    const fetchImpl = okFetch(
      JSON.stringify({
        reviews: [
          { id: 'dc-star', author: 'Star Only', rating: 4, date: '2026-12-01', text: '   ' },
          { id: 'dc-nothing', author: 'Nothing', date: '2026-12-01', text: '' },
        ],
      }),
    )

    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result).toMatchObject({ status: 'SUCCESS', fetched: 1, created: 1, skipped: 0, warnings: 1 })
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
    const createdData = mocks.prisma.feedbackItem.create.mock.calls[0][0].data as Record<string, unknown>
    expect(createdData).toMatchObject({
      venueId: 'v1',
      source: 'DISHCULT',
      externalId: 'dc-star',
      idempotencyKey: 'DISHCULT:ext:dc-star',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      body: '',
      status: 'NEW',
      riskFlag: false,
      riskReason: null,
      receivedAt: new Date('2026-12-01T00:00:00.000Z'),
    })
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SUCCESS', detail: expect.objectContaining({ created: 1, warnings: 1 }) }),
    )
  })

  it('skips keys that already exist, including soft-deleted rows, and never touches them', async () => {
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([
      { idempotencyKey: 'DISHCULT:ext:dc-101', deletedAt: new Date('2026-12-02T00:00:00Z') },
    ])
    const fetchImpl = okFetch(DISHCULT_JSON_FIXTURE)

    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result).toMatchObject({ status: 'SUCCESS', fetched: 2, created: 1, skipped: 1 })
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackItem.create.mock.calls[0][0].data.idempotencyKey).toBe('DISHCULT:ext:dc-102')
    expect(mocks.prisma.feedbackItem.update).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackItem.delete).not.toHaveBeenCalled()
  })

  it('dedupes duplicate reviews within one run and flags risk wording as an allegation', async () => {
    const duplicate = {
      id: 'dc-risk',
      author: 'Guest',
      rating: 1,
      date: '2026-12-05',
      text: 'I got food poisoning after dinner',
    }
    const fetchImpl = okFetch(JSON.stringify({ reviews: [duplicate, { ...duplicate }] }))

    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result).toMatchObject({ status: 'SUCCESS', fetched: 2, created: 1, skipped: 1 })
    const data = mocks.prisma.feedbackItem.create.mock.calls[0][0].data
    expect(data.riskFlag).toBe(true)
    expect(data.riskReason).toContain('CUSTOMER ALLEGATION')
    expect(data.customerId).toBeUndefined()
  })

  it('treats a P2002 race as a skipped duplicate', async () => {
    mocks.prisma.feedbackItem.create.mockRejectedValueOnce({ code: 'P2002' })
    const fetchImpl = okFetch(DISHCULT_JSON_FIXTURE)
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ status: 'SUCCESS', fetched: 2, created: 1, skipped: 1 })
  })

  it('caps created items at 100 per run and reports a warning', async () => {
    const reviews = Array.from({ length: 105 }, (_, index) => ({
      id: `dc-${index}`,
      author: `Guest ${index}`,
      rating: 5,
      date: '2026-12-01',
      text: `Review number ${index}`,
    }))
    const fetchImpl = okFetch(JSON.stringify({ reviews }))

    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result.status).toBe('SUCCESS')
    expect(result.fetched).toBe(105)
    expect(result.created).toBe(100)
    expect(result.warnings).toBe(1)
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(100)
    expect(mocks.logSync.mock.calls[0][0].detail.warnings).toBe(1)
  })

  it('skips existing reviews without consuming the 100-created cap', async () => {
    const reviews = Array.from({ length: 105 }, (_, index) => ({
      id: `dc-${index}`,
      author: `Guest ${index}`,
      rating: 5,
      date: '2026-12-01',
      text: `Review number ${index}`,
    }))
    mocks.prisma.feedbackItem.findMany.mockResolvedValue(
      reviews.slice(0, 100).map((review) => ({ idempotencyKey: `DISHCULT:ext:${review.id}` })),
    )
    const fetchImpl = okFetch(JSON.stringify({ reviews }))

    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result.status).toBe('SUCCESS')
    expect(result.fetched).toBe(105)
    expect(result.created).toBe(5)
    expect(result.skipped).toBe(100)
    expect(result.warnings).toBe(0)
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(5)
    expect(mocks.prisma.feedbackItem.create.mock.calls.map((call) => call[0].data.idempotencyKey)).toEqual([
      'DISHCULT:ext:dc-100',
      'DISHCULT:ext:dc-101',
      'DISHCULT:ext:dc-102',
      'DISHCULT:ext:dc-103',
      'DISHCULT:ext:dc-104',
    ])
  })

  it('does not create the same review twice when the same source repeats within a run', async () => {
    const review = { id: 'dc-dup', author: 'A', rating: 4, date: '2026-12-01', text: 'Nice' }
    const fetchImpl = okFetch(JSON.stringify({ reviews: [review, { ...review }] }))
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ created: 1, skipped: 1 })
  })
})

describe('syncFeedbackConnector — upstream failure handling', () => {
  it('records HTTP 403 as ERROR with backoff and a SyncLog row, leaving feedback untouched', async () => {
    const fetchImpl = okFetch('Forbidden', 403)
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'HTTP',
      fetched: 0,
      created: 0,
      consecutiveFailures: 1,
      nextAttemptAt: '2026-12-21T21:00:00.000Z',
    })
    expect(result.error).toContain('HTTP 403')
    const update = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(update).toMatchObject({
      lastStatus: 'ERROR',
      consecutiveFailures: 1,
      lastResult: { fetched: 0, created: 0, skipped: 0, warnings: 0 },
    })
    expect(update.lastError).toContain('HTTP 403')
    expect(update.nextAttemptAt.toISOString()).toBe('2026-12-21T21:00:00.000Z')
    expect(update.lastSyncAt).toBeUndefined()
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'PULL',
        entity: 'FEEDBACK',
        status: 'ERROR',
        externalId: 'DISHCULT',
        detail: expect.objectContaining({ errorCode: 'HTTP', consecutiveFailures: 1 }),
      }),
    )
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackItem.update).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackItem.delete).not.toHaveBeenCalled()
  })

  it('honours Retry-After on 429 as the cooldown', async () => {
    const fetchImpl = okFetch('Too Many Requests', 429, { 'retry-after': '7200' })
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ status: 'ERROR', errorCode: 'HTTP', nextAttemptAt: '2026-12-21T22:00:00.000Z' })
    expect(result.error).toContain('HTTP 429')
    const update = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(update.nextAttemptAt.toISOString()).toBe('2026-12-21T22:00:00.000Z')
    expect(mocks.logSync.mock.calls[0][0].detail.retryAfterMs).toBe(7_200_000)
  })

  it('backs off exponentially across consecutive failures (6h on the second)', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...DISHCULT_CONNECTOR,
      consecutiveFailures: 1,
    })
    const fetchImpl = okFetch('Server Error', 500)
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ status: 'ERROR', errorCode: 'HTTP', consecutiveFailures: 2 })
    expect(result.error).toContain('HTTP 500')
    expect(result.nextAttemptAt).toBe('2026-12-22T02:00:00.000Z')
  })

  it('records TIMEOUT when the request aborts', async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    })
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ status: 'ERROR', errorCode: 'TIMEOUT', consecutiveFailures: 1 })
    expect(result.error).toContain('TIMEOUT')
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
  })

  it('records BLOCKED for a challenge page and LAYOUT for an unrecognised page', async () => {
    const blocked = await syncFeedbackConnector({
      connectorId: 'c1',
      now: NOW,
      fetchImpl: okFetch(DISHCULT_CHALLENGE_FIXTURE),
    })
    expect(blocked).toMatchObject({ status: 'ERROR', errorCode: 'BLOCKED' })
    expect(blocked.error).toMatch(/^BLOCKED - /)

    const layout = await syncFeedbackConnector({
      connectorId: 'c1',
      now: NOW,
      fetchImpl: okFetch(DISHCULT_LAYOUT_FIXTURE),
    })
    expect(layout).toMatchObject({ status: 'ERROR', errorCode: 'LAYOUT' })
    expect(layout.error).toMatch(/^LAYOUT - /)
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
  })

  it('records a CONFIG error and does not fetch when the stored URL is invalid', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...DISHCULT_CONNECTOR,
      config: { url: 'http://dishcult.com/restaurant/a' },
    })
    const fetchImpl = vi.fn()
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(result).toMatchObject({ status: 'ERROR', errorCode: 'CONFIG' })
    expect(result.error).toContain('HTTPS')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('cancels discarded response bodies on rejected statuses and redirects', async () => {
    const errorCancel = vi.fn(async () => {})
    const errorRes = {
      status: 403,
      ok: false,
      headers: new Headers(),
      body: { cancel: errorCancel },
    } as unknown as Response
    const errorResult = await syncFeedbackConnector({
      connectorId: 'c1',
      now: NOW,
      fetchImpl: vi.fn(async () => errorRes),
    })
    expect(errorResult.status).toBe('ERROR')
    expect(errorCancel).toHaveBeenCalledTimes(1)

    const redirectCancel = vi.fn(async () => {})
    const redirectRes = {
      status: 302,
      ok: false,
      headers: new Headers({ location: 'https://evil.example/x' }),
      body: { cancel: redirectCancel },
    } as unknown as Response
    const redirectResult = await syncFeedbackConnector({
      connectorId: 'c1',
      now: NOW,
      fetchImpl: vi.fn(async () => redirectRes),
    })
    expect(redirectResult).toMatchObject({ status: 'ERROR', errorCode: 'REDIRECT' })
    expect(redirectCancel).toHaveBeenCalledTimes(1)
  })

  it('blocks redirects that leave the per-source allowlist and follows allowlisted ones', async () => {
    const blockedFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }))
    const blocked = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl: blockedFetch })
    expect(blocked).toMatchObject({ status: 'ERROR', errorCode: 'REDIRECT' })
    expect(blockedFetch).toHaveBeenCalledTimes(1)

    const redirectFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://www.dishcult.com/restaurant/akarana/reviews' },
        }),
      )
      .mockResolvedValueOnce(new Response(DISHCULT_JSON_FIXTURE, { status: 200 }))
    const followed = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl: redirectFetch })
    expect(followed.status).toBe('SUCCESS')
    expect(redirectFetch).toHaveBeenCalledTimes(2)
  })

  it('rejects an oversized response before parsing', async () => {
    const fetchImpl = okFetch('x'.repeat(500))
    const result = await syncFeedbackConnector({
      connectorId: 'c1',
      now: NOW,
      fetchImpl,
      maxBytes: 100,
    })
    expect(result).toMatchObject({ status: 'ERROR', errorCode: 'TOO_LARGE' })
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
  })
})

describe('syncFeedbackConnector — claim, schedule and disabled state', () => {
  it('returns SKIPPED when another run already claimed the connector', async () => {
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 0 })
    const fetchImpl = vi.fn()
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, force: true, fetchImpl })
    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'ALREADY IN PROGRESS' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'SKIPPED', detail: expect.objectContaining({ reason: 'ALREADY IN PROGRESS' }) }),
    )
    const claim = mocks.prisma.feedbackConnector.updateMany.mock.calls[0][0]
    expect(claim.where).toMatchObject({ id: 'c1', isEnabled: true, deletedAt: null, lastAttemptAt: null })
  })

  it('respects isEnabled even when forced and never fetches', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...DISHCULT_CONNECTOR,
      isEnabled: false,
    })
    const fetchImpl = vi.fn()
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, force: true, fetchImpl })
    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'DISABLED' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports the actual source for an unsupported connector and never fetches', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...DISHCULT_CONNECTOR,
      source: 'RESDIARY',
      config: { url: 'https://dishcult.com/restaurant/a' },
    })
    const fetchImpl = vi.fn()
    const result = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, force: true, fetchImpl })
    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'UNSUPPORTED SOURCE', source: 'RESDIARY' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('skips a connector whose nextAttemptAt is in the future unless force is set', async () => {
    const future = new Date('2026-12-22T10:00:00Z')
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      ...DISHCULT_CONNECTOR,
      lastAttemptAt: new Date('2026-12-21T19:00:00Z'),
      nextAttemptAt: future,
      lastStatus: 'SUCCESS',
    })
    const fetchImpl = okFetch(DISHCULT_JSON_FIXTURE)
    const skipped = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, fetchImpl })
    expect(skipped).toMatchObject({ status: 'SKIPPED', reason: 'NOT DUE' })
    expect(fetchImpl).not.toHaveBeenCalled()

    const forced = await syncFeedbackConnector({ connectorId: 'c1', now: NOW, force: true, fetchImpl })
    expect(forced.status).toBe('SUCCESS')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const claim = mocks.prisma.feedbackConnector.updateMany.mock.calls[0][0]
    expect(claim.where.OR).toBeUndefined()
  })
})

describe('runFeedbackSyncAll', () => {
  it('queries live non-demo venues + enabled connectors and skips not-due rows without fetching', async () => {
    const future = new Date('2026-12-22T10:00:00Z')
    mocks.prisma.feedbackConnector.findMany.mockResolvedValue([
      { ...DISHCULT_CONNECTOR, nextAttemptAt: future },
    ])
    const fetchImpl = vi.fn()
    const results = await runFeedbackSyncAll({ now: NOW, fetchImpl })
    expect(mocks.prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isActive: true, isDemo: false, deletedAt: null }),
      }),
    )
    expect(mocks.prisma.feedbackConnector.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isEnabled: true, deletedAt: null }),
      }),
    )
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ status: 'SKIPPED', reason: 'NOT DUE' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.logSync).not.toHaveBeenCalled()
  })

  it('runs due connectors sequentially and one failure never stops the rest', async () => {
    mocks.prisma.feedbackConnector.findMany.mockResolvedValue([DISHCULT_CONNECTOR, GOOGLE_CONNECTOR])
    mocks.prisma.feedbackConnector.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'c1' ? { ...DISHCULT_CONNECTOR } : { ...GOOGLE_CONNECTOR },
    )
    const order: string[] = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      order.push(url)
      if (url.includes('dishcult.com')) return new Response('Forbidden', { status: 403 })
      return new Response(GOOGLE_HTML_FIXTURE, { status: 200 })
    })

    const results = await runFeedbackSyncAll({ now: NOW, force: true, fetchImpl })

    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({ connectorId: 'c1', status: 'ERROR', errorCode: 'HTTP' })
    expect(results[1]).toMatchObject({ connectorId: 'c2', status: 'SUCCESS', created: 2 })
    expect(order).toEqual([DISHCULT_PAGE_URL, GOOGLE_PAGE_URL])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('returns an empty list with no live venues and makes no connector query', async () => {
    mocks.prisma.venue.findMany.mockResolvedValue([])
    const results = await runFeedbackSyncAll({ now: NOW })
    expect(results).toEqual([])
    expect(mocks.prisma.feedbackConnector.findMany).not.toHaveBeenCalled()
  })
})

// ─── Google Business Profile API path (#617) ────────────────────────────────

const API_ENV_KEYS = [
  'NEXTAUTH_SECRET',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
  'APP_URL',
  'GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT',
  'GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT',
] as const

function googleReview(id: string, overrides: Record<string, unknown> = {}) {
  return {
    reviewId: id,
    reviewer: { displayName: `Reviewer ${id}` },
    starRating: 'FIVE',
    comment: `Comment ${id}`,
    createTime: '2026-12-10T01:00:00Z',
    ...overrides,
  }
}

function googleApiJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('syncFeedbackConnector — Google Business Profile API path (#617)', () => {
  const savedEnv: Record<string, string | undefined> = {}
  const apiRow = (overrides: Record<string, unknown> = {}) => ({
    ...DISHCULT_CONNECTOR,
    id: 'c2',
    venueId: 'v1',
    source: 'GOOGLE',
    config: null,
    googleApiEnabled: true,
    googleAccountId: '123',
    googleLocationId: '456',
    googleLocationName: 'Akarana Eatery',
    googleAccessToken: encryptSecret('access-1'),
    googleRefreshToken: encryptSecret('refresh-1'),
    googleTokenExpiresAt: new Date('2026-12-21T23:00:00.000Z'),
    googleConnectedAt: new Date('2026-12-01T00:00:00.000Z'),
    googleSyncFromDate: null as Date | null,
    googleRequestDayKey: null as string | null,
    googleRequestDayCount: 0,
    googleRequestMonthKey: null as string | null,
    googleRequestMonthCount: 0,
    googleBackfillPageToken: null as string | null,
    googleBackfillSkip: 0,
    googleBackfillStopAfterPage: false,
    ...overrides,
  })

  beforeEach(() => {
    for (const key of API_ENV_KEYS) savedEnv[key] = process.env[key]
    process.env.NEXTAUTH_SECRET = 'sync-google-api-test-secret'
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
    process.env.APP_URL = 'https://hospo.example'
    delete process.env.GOOGLE_OAUTH_REDIRECT_URI
    delete process.env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT
    delete process.env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT
  })

  afterEach(() => {
    for (const key of API_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
  })

  it('creates rating-only reviews with body "" and skips only no-rating/no-comment reviews', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      googleApiJson({
        reviews: [
          {
            reviewId: 'rev-star',
            reviewer: { displayName: 'Star Only' },
            starRating: 'FIVE',
            createTime: '2026-12-10T01:00:00Z',
          },
          {
            reviewId: 'rev-empty',
            comment: '',
            createTime: '2026-12-10T01:00:00Z',
          },
          {
            reviewId: 'rev-text',
            comment: 'Text without stars',
            createTime: '2026-12-11T01:00:00Z',
          },
        ],
      }),
    )

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'SUCCESS',
      fetched: 2,
      created: 2,
      skipped: 0,
      warnings: 1,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const url = new URL(String(fetchImpl.mock.calls[0][0]))
    expect(url.origin + url.pathname).toBe(
      'https://mybusiness.googleapis.com/v4/accounts/123/locations/456/reviews',
    )
    expect(url.searchParams.get('pageSize')).toBe(String(GOOGLE_REVIEWS_PAGE_SIZE))
    expect(url.searchParams.get('orderBy')).toBe('updateTime desc')
    expect((fetchImpl.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer access-1',
    })

    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(2)
    const starData = mocks.prisma.feedbackItem.create.mock.calls[0][0].data as Record<string, unknown>
    expect(starData).toMatchObject({
      venueId: 'v1',
      source: 'GOOGLE',
      externalId: 'rev-star',
      idempotencyKey: 'GOOGLE:ext:rev-star',
      authorLabel: 'Star Only',
      rating: 5,
      ratingScale: 5,
      body: '',
      receivedAt: new Date('2026-12-10T00:00:00.000Z'),
      status: 'NEW',
      riskFlag: false,
    })
    expect(starData.payload).toMatchObject({
      source: 'GOOGLE_BUSINESS_PROFILE_API',
      externalId: 'rev-star',
      starRating: 'FIVE',
    })
    const textData = mocks.prisma.feedbackItem.create.mock.calls[1][0].data as Record<string, unknown>
    expect(textData).toMatchObject({
      externalId: 'rev-text',
      idempotencyKey: 'GOOGLE:ext:rev-text',
      rating: null,
      body: 'Text without stars',
    })
    expect(mocks.prisma.feedbackItem.create.mock.calls[0][0].data.history).toEqual([
      expect.objectContaining({ type: 'IMPORTED', note: 'AUTO-IMPORTED FROM GOOGLE SYNC' }),
    ])
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'SUCCESS',
        detail: expect.objectContaining({ fetched: 2, created: 2, skipped: 0, warnings: 1 }),
      }),
    )
  })

  it('stops after one page when it reaches a known stored review id and never overwrites it', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([
      { idempotencyKey: 'GOOGLE:ext:rev-known' },
    ])
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      googleApiJson({
        reviews: [googleReview('rev-new'), googleReview('rev-known')],
        nextPageToken: 'page-2',
      }),
    )

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'SUCCESS',
      fetched: 2,
      created: 1,
      skipped: 1,
      warnings: 0,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][0])).not.toContain('pageToken=')
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackItem.create.mock.calls[0][0].data.idempotencyKey).toBe(
      'GOOGLE:ext:rev-new',
    )
    expect(mocks.prisma.feedbackItem.update).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackItem.delete).not.toHaveBeenCalled()
  })

  it('pages newest-first while new reviews appear, then stops when the next page reaches a known id', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([
      { idempotencyKey: 'GOOGLE:ext:rev-known' },
    ])
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        googleApiJson({
          reviews: [googleReview('rev-1'), googleReview('rev-2')],
          nextPageToken: 'page-2',
        }),
      )
      .mockResolvedValueOnce(
        googleApiJson({
          reviews: [googleReview('rev-3'), googleReview('rev-known')],
          nextPageToken: 'page-3',
        }),
      )
    const sleep = vi.fn(async () => {})

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl,
      sleep,
    })

    expect(result).toMatchObject({
      status: 'SUCCESS',
      fetched: 4,
      created: 3,
      skipped: 1,
      warnings: 0,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(new URL(String(fetchImpl.mock.calls[1][0])).searchParams.get('pageToken')).toBe('page-2')
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(1000)
  })

  it('stops at the bounded page cap and reports a warning', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    let page = 0
    const fetchImpl = vi.fn(async () => {
      page += 1
      return googleApiJson({
        reviews: [googleReview(`rev-page-${page}`)],
        nextPageToken: `page-${page + 1}`,
      })
    })
    const sleep = vi.fn(async () => {})

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl,
      sleep,
    })

    expect(result.status).toBe('SUCCESS')
    expect(result.fetched).toBe(GOOGLE_REVIEWS_MAX_PAGES)
    expect(result.created).toBe(GOOGLE_REVIEWS_MAX_PAGES)
    expect(result.warnings).toBe(1)
    expect(fetchImpl).toHaveBeenCalledTimes(GOOGLE_REVIEWS_MAX_PAGES)
    expect(sleep).toHaveBeenCalledTimes(GOOGLE_REVIEWS_MAX_PAGES - 1)
    const logArg = mocks.logSync.mock.calls[0][0] as { detail: { warnings: number } }
    expect(logArg.detail.warnings).toBe(1)
  })

  it('stops below googleSyncFromDate and skips older reviews on the same page', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({ googleSyncFromDate: new Date('2026-12-05T00:00:00.000Z') }),
    )
    const fetchImpl = vi.fn(async () =>
      googleApiJson({
        reviews: [
          googleReview('rev-newer', { createTime: '2026-12-10T01:00:00Z' }),
          googleReview('rev-old', { createTime: '2026-12-01T01:00:00Z' }),
        ],
        nextPageToken: 'page-2',
      }),
    )

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'SUCCESS',
      fetched: 2,
      created: 1,
      skipped: 1,
      warnings: 1,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackItem.create.mock.calls[0][0].data.externalId).toBe('rev-newer')
  })

  it('uses one reviews request on a quiet day and refreshes an expired token first', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([
      { idempotencyKey: 'GOOGLE:ext:rev-known' },
    ])
    const quietFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      googleApiJson({ reviews: [googleReview('rev-known')] }),
    )
    const quiet = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: quietFetch,
    })
    expect(quiet).toMatchObject({ status: 'SUCCESS', fetched: 1, created: 0, skipped: 1 })
    expect(quietFetch).toHaveBeenCalledTimes(1)
    expect(String(quietFetch.mock.calls[0][0])).toContain('/reviews?')

    vi.clearAllMocks()
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        googleAccessToken: encryptSecret('old-access'),
        googleTokenExpiresAt: new Date('2026-12-20T00:00:00.000Z'),
      }),
    )
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([
      { idempotencyKey: 'GOOGLE:ext:rev-known' },
    ])
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.feedbackItem.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: `f-${String(data.idempotencyKey)}`,
        ...data,
      }),
    )
    mocks.logSync.mockResolvedValue(undefined)
    const refreshFetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === GOOGLE_OAUTH_TOKEN_URL) {
        return googleApiJson({
          access_token: 'new-access',
          expires_in: 3600,
          scope: GOOGLE_BUSINESS_SCOPE,
        })
      }
      return googleApiJson({ reviews: [googleReview('rev-known')] })
    })
    const refreshed = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: refreshFetch,
      sleep: vi.fn(async () => {}),
    })
    expect(refreshed).toMatchObject({ status: 'SUCCESS', fetched: 1, created: 0, skipped: 1 })
    expect(refreshFetch).toHaveBeenCalledTimes(2)
    expect(String(refreshFetch.mock.calls[0][0])).toBe(GOOGLE_OAUTH_TOKEN_URL)
    expect((refreshFetch.mock.calls[1][1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer new-access',
    })
    const tokenUpdate = mocks.prisma.feedbackConnector.update.mock.calls
      .map((call) => call[0].data as Record<string, unknown>)
      .find((data) => typeof data.googleAccessToken === 'string')
    expect(tokenUpdate?.googleAccessToken).toMatch(/^v1:/)
    expect(decryptSecret(String(tokenUpdate?.googleAccessToken))).toBe('new-access')
    expect(JSON.stringify(mocks.logSync.mock.calls)).not.toContain('new-access')
    expect(JSON.stringify(mocks.logSync.mock.calls)).not.toContain('old-access')
  })

  it('caps API-created rows at 100 per run with a warning', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    const reviews = Array.from({ length: 105 }, (_, index) => googleReview(`rev-${index}`))
    const fetchImpl = vi.fn(async () => googleApiJson({ reviews }))

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result.status).toBe('SUCCESS')
    expect(result.fetched).toBe(105)
    expect(result.created).toBe(100)
    expect(result.warnings).toBe(1)
    expect(mocks.prisma.feedbackItem.create).toHaveBeenCalledTimes(100)
  })

  it('maps API errors to clear AUTH/API/HTTP failures and backoff', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    const forbidden = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: vi.fn(async () => new Response('denied', { status: 403 })),
    })
    expect(forbidden).toMatchObject({
      status: 'ERROR',
      errorCode: 'API',
      fetched: 0,
      created: 0,
      consecutiveFailures: 1,
    })
    expect(forbidden.error).toBe('API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL')
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'ERROR',
        detail: expect.objectContaining({ errorCode: 'API', fetched: 0, created: 0 }),
      }),
    )

    vi.clearAllMocks()
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    mocks.logSync.mockResolvedValue(undefined)
    const notFound = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: vi.fn(async () => new Response('missing', { status: 404 })),
    })
    expect(notFound).toMatchObject({ status: 'ERROR', errorCode: 'API' })
    expect(notFound.error).toBe('LOCATION NOT FOUND - REMAP')

    vi.clearAllMocks()
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    mocks.logSync.mockResolvedValue(undefined)
    const limited = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: vi.fn(
        async () => new Response('slow', { status: 429, headers: { 'retry-after': '7200' } }),
      ),
    })
    expect(limited).toMatchObject({
      status: 'ERROR',
      errorCode: 'HTTP',
      nextAttemptAt: '2026-12-21T22:00:00.000Z',
    })
    expect(limited.error).toContain('HTTP 429')
  })

  it('refreshes once on a 401 and retries the reviews request', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(apiRow())
    let reviewsCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === GOOGLE_OAUTH_TOKEN_URL) {
        return googleApiJson({
          access_token: 'refreshed-access',
          expires_in: 3600,
          scope: GOOGLE_BUSINESS_SCOPE,
        })
      }
      reviewsCalls += 1
      if (reviewsCalls === 1) return new Response('unauthorised', { status: 401 })
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer refreshed-access')
      return googleApiJson({ reviews: [googleReview('rev-401')] })
    })
    const sleep = vi.fn(async () => {})

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl,
      sleep,
    })

    expect(result).toMatchObject({ status: 'SUCCESS', fetched: 1, created: 1 })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(String(fetchImpl.mock.calls[1][0])).toBe(GOOGLE_OAUTH_TOKEN_URL)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('records NEEDS RECONNECT for a refresh invalid_grant and never logs tokens', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        googleAccessToken: encryptSecret('old-access'),
        googleRefreshToken: encryptSecret('refresh-secret-xyz'),
        googleTokenExpiresAt: new Date('2026-12-20T00:00:00.000Z'),
      }),
    )
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      googleApiJson({ error: 'invalid_grant', error_description: 'revoked refresh-secret-xyz' }, 400),
    )

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'AUTH',
      fetched: 0,
      created: 0,
      consecutiveFailures: 1,
      nextAttemptAt: '2026-12-21T21:00:00.000Z',
    })
    expect(result.error).toContain('NOT AUTHORISED - RECONNECT GOOGLE')
    expect(result.error).toContain('invalid_grant')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][0])).toBe(GOOGLE_OAUTH_TOKEN_URL)
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
    const update = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(update).toMatchObject({ lastStatus: 'ERROR', consecutiveFailures: 1 })
    expect(update.lastError).toContain('NOT AUTHORISED - RECONNECT GOOGLE')
    expect(JSON.stringify(result)).not.toContain('refresh-secret-xyz')
    expect(JSON.stringify(result)).not.toContain('old-access')
    expect(JSON.stringify(mocks.logSync.mock.calls)).not.toContain('refresh-secret-xyz')
  })

  it('treats an undecryptable API token as NEEDS RECONNECT without scraping the public page', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        config: { url: GOOGLE_PAGE_URL },
        googleAccessToken: 'garbage-access',
        googleRefreshToken: 'garbage-refresh',
      }),
    )
    const fetchImpl = vi.fn()

    const result = await syncFeedbackConnector({ connectorId: 'c2', now: NOW, fetchImpl })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'AUTH',
      error: 'NOT AUTHORISED - RECONNECT GOOGLE',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('hard-blocks at the daily cap with zero HTTP calls even with force=true', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 100,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 5,
      }),
    )
    const fetchImpl = vi.fn()

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
    })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'BUDGET',
      fetched: 0,
      created: 0,
      skipped: 0,
      warnings: 0,
      nextAttemptAt: '2026-12-22T00:00:00.000Z',
      consecutiveFailures: 1,
    })
    expect(result.error).toBe('REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackItem.create).not.toHaveBeenCalled()
    const update = mocks.prisma.feedbackConnector.update.mock.calls.find(
      (call) => (call[0].data as Record<string, unknown>).lastStatus === 'ERROR',
    )![0].data
    expect(update).toMatchObject({
      lastStatus: 'ERROR',
      lastError: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
      lastResult: { fetched: 0, created: 0, skipped: 0, warnings: 0 },
      consecutiveFailures: 1,
      nextAttemptAt: new Date('2026-12-22T00:00:00.000Z'),
    })
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'ERROR',
        externalId: 'GOOGLE',
        detail: expect.objectContaining({
          errorCode: 'BUDGET',
          scope: 'DAILY',
          window: '2026-12-21',
          used: 100,
          limit: 100,
          fetched: 0,
          created: 0,
          skipped: 0,
          warnings: 0,
        }),
      }),
    )
  })

  it('hard-blocks at the monthly cap with next-month rollover and zero HTTP calls', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 10,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 1000,
      }),
    )
    const fetchImpl = vi.fn()

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
    })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'BUDGET',
      error: 'REQUEST LIMIT REACHED - MONTHLY GOOGLE API BUDGET (1000/1000)',
      nextAttemptAt: '2027-01-01T00:00:00.000Z',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          errorCode: 'BUDGET',
          scope: 'MONTHLY',
          window: '2026-12',
          used: 1000,
          limit: 1000,
        }),
      }),
    )
  })

  it('blocks a required token refresh at the budget with zero HTTP calls', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({
        googleAccessToken: encryptSecret('old-access'),
        googleTokenExpiresAt: new Date('2026-12-20T00:00:00.000Z'),
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 100,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 5,
      }),
    )
    const fetchImpl = vi.fn()

    const result = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
    })

    expect(result).toMatchObject({
      status: 'ERROR',
      errorCode: 'BUDGET',
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps the public Maps page path when the API is disabled or incomplete', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({ googleApiEnabled: false, config: { url: GOOGLE_PAGE_URL } }),
    )
    const disabledFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(GOOGLE_HTML_FIXTURE, { status: 200 }),
    )
    const disabled = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: disabledFetch,
    })
    expect(disabled.status).toBe('SUCCESS')
    expect(disabled.created).toBe(2)
    expect(String(disabledFetch.mock.calls[0][0])).toBe(GOOGLE_PAGE_URL)
    expect(disabledFetch).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue(
      apiRow({ googleLocationId: null, config: { url: GOOGLE_PAGE_URL } }),
    )
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.feedbackItem.findMany.mockResolvedValue([])
    mocks.prisma.feedbackItem.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: `f-${String(data.idempotencyKey)}`,
        ...data,
      }),
    )
    mocks.logSync.mockResolvedValue(undefined)
    const incompleteFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(GOOGLE_HTML_FIXTURE, { status: 200 }),
    )
    const incomplete = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl: incompleteFetch,
    })
    expect(incomplete.status).toBe('SUCCESS')
    expect(String(incompleteFetch.mock.calls[0][0])).toBe(GOOGLE_PAGE_URL)
  })

  it('resumes a locked backlog across runs (page + mid-page offset) and returns to one-request quiet days', async () => {
    const makeReviews = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        googleReview(`rev-${String(start + index).padStart(3, '0')}`),
      )
    const pages: Record<string, unknown> = {
      '': { reviews: makeReviews(1, 30), nextPageToken: 'tok-2' },
      'tok-2': { reviews: makeReviews(31, 30), nextPageToken: 'tok-3' },
      'tok-3': { reviews: makeReviews(61, 30), nextPageToken: 'tok-4' },
      'tok-4': { reviews: makeReviews(91, 30) },
    }
    const storedKeys: string[] = []
    let row: Record<string, unknown> = apiRow()
    mocks.prisma.feedbackConnector.findUnique.mockImplementation(async () => ({ ...row }))
    mocks.prisma.feedbackConnector.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data }
        return { ...row }
      },
    )
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.feedbackItem.findMany.mockImplementation(async () =>
      storedKeys.map((key) => ({ idempotencyKey: key })),
    )
    mocks.prisma.feedbackItem.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        storedKeys.push(String(data.idempotencyKey))
        return { id: `f-${storedKeys.length}`, ...data }
      },
    )
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const token = new URL(String(input)).searchParams.get('pageToken') ?? ''
      calls.push(token)
      return googleApiJson(pages[token])
    })
    const sleep = vi.fn(async () => {})

    // Run 1: 4 pages of 30 reviews; the 100-created cap hits mid page 4.
    const run1 = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      fetchImpl,
      sleep,
    })
    expect(run1).toMatchObject({ status: 'SUCCESS', fetched: 120, created: 100, skipped: 0 })
    expect(run1.warnings).toBe(1)
    expect(calls).toEqual(['', 'tok-2', 'tok-3', 'tok-4'])
    expect(storedKeys).toHaveLength(100)
    expect(row.googleBackfillPageToken).toBe('tok-4')
    expect(row.googleBackfillSkip).toBe(10)
    expect(row.googleBackfillStopAfterPage).toBe(false)
    // Final update persisted the continuation cursor and one row-cap warning.
    const logDetail = (mocks.logSync.mock.calls[0][0] as { detail: { warnings: number } }).detail
    expect(logDetail.warnings).toBe(1)

    // Run 2: resume page 4 at raw entry offset 10 and finish the backlog.
    calls.length = 0
    const run2 = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
      sleep,
    })
    expect(run2).toMatchObject({ status: 'SUCCESS', created: 20, warnings: 0 })
    expect(calls).toEqual(['tok-4'])
    expect(storedKeys).toHaveLength(120)
    expect(new Set(storedKeys).size).toBe(120)
    expect(row.googleBackfillPageToken).toBeNull()
    expect(row.googleBackfillSkip).toBe(0)
    expect(row.googleBackfillStopAfterPage).toBe(false)

    // Run 3: quiet day after catch-up — newest page is all known → 1 request.
    fetchImpl.mockClear()
    calls.length = 0
    const run3 = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
      sleep,
    })
    expect(run3).toMatchObject({ status: 'SUCCESS', created: 0 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([''])
  })

  it('persists a stop-after-page boundary when the created cap hits mid stop page and stops after the page resumes', async () => {
    const makeReviews = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        googleReview(`rev-${String(start + index).padStart(3, '0')}`),
      )
    // 30 skipped placeholders? Use 105 reviews on one page with an existing key at index 0:
    // page 1 has known rev-known + 104 new; cap hits after 100 new at raw index 101.
    const pageReviews = [
      googleReview('rev-known'),
      ...makeReviews(1, 104),
    ]
    let row: Record<string, unknown> = apiRow({
      googleSyncFromDate: null,
    })
    mocks.prisma.feedbackConnector.findUnique.mockImplementation(async () => ({ ...row }))
    mocks.prisma.feedbackConnector.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data }
        return { ...row }
      },
    )
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
    const stored = new Set<string>(['GOOGLE:EXT:REV-KNOWN'])
    mocks.prisma.feedbackItem.findMany.mockImplementation(async () =>
      [...stored].map((key) => ({ idempotencyKey: key.toLowerCase() })),
    )
    mocks.prisma.feedbackItem.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        stored.add(String(data.idempotencyKey).toUpperCase())
        return { id: `f-${stored.size}`, ...data }
      },
    )
    const fetchImpl = vi.fn(async () =>
      googleApiJson({ reviews: pageReviews, nextPageToken: 'page-2' }),
    )
    const sleep = vi.fn(async () => {})

    const run1 = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
      sleep,
    })
    expect(run1).toMatchObject({ status: 'SUCCESS', created: 100 })
    // Known id triggered stop-after-page; cap hit mid-page so cursor keeps that.
    expect(row.googleBackfillPageToken).toBeNull()
    expect(row.googleBackfillSkip).toBe(101)
    expect(row.googleBackfillStopAfterPage).toBe(true)

    // Run 2 resumes the remaining 4 new entries, then stops (does not fetch page-2).
    fetchImpl.mockClear()
    const run2 = await syncFeedbackConnector({
      connectorId: 'c2',
      now: NOW,
      force: true,
      fetchImpl,
      sleep,
    })
    expect(run2).toMatchObject({ status: 'SUCCESS', created: 4, skipped: 0 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(row.googleBackfillPageToken).toBeNull()
    expect(row.googleBackfillSkip).toBe(0)
    expect(row.googleBackfillStopAfterPage).toBe(false)
  })
})
