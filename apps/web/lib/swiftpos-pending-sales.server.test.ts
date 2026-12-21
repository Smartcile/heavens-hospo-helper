import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchKitchenDockets: vi.fn(),
  fetchSwiftPosProbe: vi.fn(),
}))

vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchKitchenDockets: mocks.fetchKitchenDockets,
    fetchSwiftPosProbe: mocks.fetchSwiftPosProbe,
  }
})

import { loadPendingSales } from '@/lib/swiftpos-pending-sales.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

const CONNECTION = {
  baseUrl: 'http://swift-a:5080',
  authMode: 'NONE' as const,
  authToken: null,
}

const baseInput = {
  connection: CONNECTION,
  venueId: 'A',
  fingerprint: 'http://swift-a:5080|NONE',
}

const FRESH_HEALTH = {
  checkedAt: '2026-12-15T01:00:00Z',
  ok: true,
  sources: [
    {
      name: 'tabletracking',
      state: 'fresh',
      lastSuccess: { finishedAt: '2026-12-15T00:59:00Z' },
    },
  ],
}

const OPEN_DOCKETS = [
  {
    transactionId: 9001,
    transactionKey: '9001',
    source: 'OPEN_TABLE' as const,
    tableNumber: 12,
    tableName: 'TABLE 12',
    booking: 'SMITH',
    covers: 4,
    clerk: '7 (Jane)',
    terminal: 'BAR',
    opened: '2026-12-14 22:15:00',
    saleTotal: 120.5,
    locationNumber: 1,
    locationName: 'MAIN BAR',
    lines: [],
  },
  {
    transactionId: 9002,
    transactionKey: '9002',
    source: 'OPEN_TABLE' as const,
    tableNumber: 5,
    tableName: 'TABLE 5',
    booking: '',
    covers: 2,
    clerk: '8 (Sam)',
    terminal: 'BAR',
    opened: '2026-12-15 18:00:00',
    saleTotal: 30,
    locationNumber: 2,
    locationName: 'UPSTAIRS',
    lines: [],
  },
]

let nowMs = Date.UTC(2026, 11, 15, 1, 0, 0)

function advance(ms: number) {
  nowMs += ms
}

beforeEach(() => {
  vi.clearAllMocks()
  nowMs = Date.UTC(2026, 11, 15, 1, 0, 0)
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
  resetSwiftPosRouteCaches()
  mocks.fetchKitchenDockets.mockResolvedValue(OPEN_DOCKETS)
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: FRESH_HEALTH })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadPendingSales cache + freshness (#558)', () => {
  it('reads all open sales (no date window), caches ~60 s and reports live freshness', async () => {
    const first = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(first.available).toBe(true)
    expect(first.total).toBe(150.5)
    expect(first.tableCount).toBe(2)
    expect(first.fetchedAt).toBe(new Date(nowMs).toISOString())
    expect(first.freshness.level).toBe('LIVE')
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledWith(CONNECTION, null, '')
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    advance(59_999)
    const second = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(second.total).toBe(150.5)
    expect(second.fetchedAt).toBe(first.fetchedAt)
    expect(second.freshness).toEqual(first.freshness)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    advance(2)
    await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })

  it('bypasses the cache with force (refresh=1)', async () => {
    await loadPendingSales({ ...baseInput, now: () => nowMs })
    await loadPendingSales({ ...baseInput, now: () => nowMs, force: true })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('applies location scope and excluded table numbers after the vendor cache', async () => {
    const initial = await loadPendingSales({
      ...baseInput,
      now: () => nowMs,
      locationScope: { source: 'EXPLICIT', locations: [1, 2] },
    })
    expect(initial.available).toBe(true)
    expect(initial.total).toBe(150.5)
    expect(initial.tableCount).toBe(2)

    const excluded = await loadPendingSales({
      ...baseInput,
      now: () => nowMs,
      excludedTableNumbers: ['12'],
    })
    expect(excluded.available).toBe(true)
    expect(excluded.total).toBe(30)
    expect(excluded.tableCount).toBe(1)
    expect(excluded.excludedTotal).toBe(120.5)
    expect(excluded.excludedTableCount).toBe(1)
    expect(excluded.tables.find((table) => table.tableNumber === 12)?.excluded).toBe(true)

    const scoped = await loadPendingSales({
      ...baseInput,
      now: () => nowMs,
      locationScope: { source: 'CONFIGURED', locations: [2] },
    })
    expect(scoped.available).toBe(true)
    expect(scoped.total).toBe(30)
    expect(scoped.tableCount).toBe(1)
    expect(scoped.tables.map((table) => table.tableNumber)).toEqual([5])
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
  })

  it('flags a stale or unknown table-tracking snapshot without hiding the pending total', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T00:59:00Z',
        ok: false,
        sources: [{ name: 'tabletracking', state: 'stale' }],
      },
    })
    const stale = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(stale.available).toBe(true)
    expect(stale.total).toBe(150.5)
    expect(stale.freshness.level).toBe('STALE')
    expect(stale.freshness.message).toContain('STALE')

    resetSwiftPosRouteCaches()
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 500, body: null })
    const unknown = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(unknown.available).toBe(true)
    expect(unknown.freshness.level).toBe('UNKNOWN')
  })
})

describe('loadPendingSales soft-fail (#558)', () => {
  it('soft-fails on table-tracking 404/500/timeout without throwing', async () => {
    for (const rejection of [
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error'),
      new Error('The operation was aborted due to timeout'),
    ]) {
      resetSwiftPosRouteCaches()
      vi.clearAllMocks()
      mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: FRESH_HEALTH })
      mocks.fetchKitchenDockets.mockRejectedValue(rejection)
      const result = await loadPendingSales({ ...baseInput, now: () => nowMs })
      expect(result.available).toBe(false)
      expect(result.total).toBe(0)
      expect(result.tableCount).toBe(0)
      expect(result.tables).toEqual([])
      expect(result.fetchedAt).toBeNull()
      expect(result.error).toBeTruthy()
    }
  })

  it('maps an auth failure to a readable message', async () => {
    mocks.fetchKitchenDockets.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const result = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(result.available).toBe(false)
    expect(result.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
  })

  it('soft-fails when the payload omits saleTotal (older vendor build)', async () => {
    mocks.fetchKitchenDockets.mockResolvedValue([
      { ...OPEN_DOCKETS[0], saleTotal: null },
    ])
    const result = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(result.available).toBe(false)
    expect(result.error).toContain('SALE TOTAL')
    expect(result.total).toBe(0)
    expect(result.fetchedAt).toBeNull()
  })

  it('does not cache a failed vendor read: the next call retries and succeeds', async () => {
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(failed.available).toBe(false)

    const retried = await loadPendingSales({ ...baseInput, now: () => nowMs })
    expect(retried.available).toBe(true)
    expect(retried.total).toBe(150.5)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
  })
})
