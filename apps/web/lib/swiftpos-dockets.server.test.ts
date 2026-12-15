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

import { loadKitchenDockets, resetSwiftPosDocketCache } from '@/lib/swiftpos-dockets.server'

const CONNECTION = {
  baseUrl: 'http://swift-a:5080',
  authMode: 'NONE' as const,
  authToken: null,
}

const baseInput = {
  connection: CONNECTION,
  venueId: 'A',
  fingerprint: 'http://swift-a:5080|NONE',
  minutes: 60,
  timezone: 'Pacific/Auckland',
}

const FRESH_HEALTH = {
  checkedAt: '2026-12-15T11:59:00Z',
  ok: true,
  sources: [
    {
      name: 'tabletracking',
      state: 'fresh',
      lastSuccess: { finishedAt: '2026-12-15T11:56:00Z' },
    },
  ],
}

let nowMs = Date.UTC(2026, 11, 15, 12, 0, 0)

function advance(ms: number) {
  nowMs += ms
}

beforeEach(() => {
  vi.clearAllMocks()
  nowMs = Date.UTC(2026, 11, 15, 12, 0, 0)
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
  resetSwiftPosDocketCache()
  mocks.fetchKitchenDockets.mockResolvedValue([
    { transactionId: 9001, tableNumber: 12, lines: [] },
  ])
  mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 200, body: FRESH_HEALTH })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadKitchenDockets cache (#312 + #374)', () => {
  it('serves a repeat within 4 s from cache with the original fetchedAt/window/freshness', async () => {
    const first = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(first.cached).toBe(false)
    expect(first.fetchedAt).toBe(nowMs)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    advance(3_999)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(true)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)
    expect(second.fetchedAt).toBe(first.fetchedAt)
    expect(second.from).toBe(first.from)
    expect(second.to).toBe(first.to)
    expect(second.freshness).toEqual(first.freshness)
    expect(second.dockets).toEqual(first.dockets)
    expect(second.freshness.level).toBe('LIVE')
  })

  it('refetches dockets after the 4 s expiry but reuses the ~10 s health probe', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    advance(4_001)
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    // Still inside the health TTL; once past 10 s the probe refetches too.
    advance(6_000)
    const third = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(third.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(3)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('separates the cache per minutes window, venue and connection fingerprint', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    await loadKitchenDockets({ ...baseInput, minutes: 30, now: () => nowMs })
    await loadKitchenDockets({ ...baseInput, venueId: 'B', now: () => nowMs })
    await loadKitchenDockets({
      ...baseInput,
      fingerprint: 'http://swift-a:5080|TOKEN:abc123',
      now: () => nowMs,
    })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(4)
  })

  it('single-flights concurrent loads into one vendor call', async () => {
    let resolveDockets!: (value: unknown) => void
    mocks.fetchKitchenDockets.mockReturnValue(
      new Promise((resolve) => {
        resolveDockets = resolve
      }),
    )

    const first = loadKitchenDockets({ ...baseInput, now: () => nowMs })
    const second = loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(1)

    resolveDockets([{ transactionId: 1, lines: [] }])
    const results = await Promise.all([first, second])
    expect(results.map((r) => r.dockets)).toEqual([
      [{ transactionId: 1, lines: [] }],
      [{ transactionId: 1, lines: [] }],
    ])
  })

  it('force (manual refresh) bypasses both caches', async () => {
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    const forced = await loadKitchenDockets({ ...baseInput, force: true, now: () => nowMs })
    expect(forced.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('health failure yields UNKNOWN freshness but still returns dockets', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toEqual([{ transactionId: 9001, tableNumber: 12, lines: [] }])
    expect(result.freshness).toMatchObject({ level: 'UNKNOWN', vendorState: null })
  })

  it('does not cache a resolved probe failure for the 10 s health TTL', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({ httpStatus: 404, body: null })
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(1)

    // Dockets cache expires at 4 s; the failed probe was not cached, so it retries.
    advance(4_001)
    await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(mocks.fetchSwiftPosProbe).toHaveBeenCalledTimes(2)
  })

  it('a throwing health probe never fails the dockets read', async () => {
    mocks.fetchSwiftPosProbe.mockRejectedValue(new Error('probe broke'))
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.dockets).toHaveLength(1)
    expect(result.freshness.level).toBe('UNKNOWN')
  })

  it('maps a stale tabletracking source to STALE while dockets still return', async () => {
    mocks.fetchSwiftPosProbe.mockResolvedValue({
      httpStatus: 200,
      body: {
        checkedAt: '2026-12-15T11:59:00Z',
        ok: false,
        sources: [{ name: 'tabletracking', state: 'stale' }],
      },
    })
    const result = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(result.freshness.level).toBe('STALE')
    expect(result.dockets).toHaveLength(1)
  })

  it('never caches a thrown vendor error and reset clears the cache', async () => {
    mocks.fetchKitchenDockets.mockRejectedValueOnce(new Error('connection refused'))
    await expect(loadKitchenDockets({ ...baseInput, now: () => nowMs })).rejects.toThrow(
      'connection refused',
    )
    const second = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(second.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(2)

    resetSwiftPosDocketCache()
    const third = await loadKitchenDockets({ ...baseInput, now: () => nowMs })
    expect(third.cached).toBe(false)
    expect(mocks.fetchKitchenDockets).toHaveBeenCalledTimes(3)
  })
})
