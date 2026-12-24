import { beforeEach, describe, expect, it, vi } from 'vitest'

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
