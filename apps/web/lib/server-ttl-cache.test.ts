import { describe, expect, it, vi } from 'vitest'
import {
  buildCacheKey,
  createTtlCache,
  normaliseCacheQuery,
} from '@/lib/server-ttl-cache'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('normaliseCacheQuery', () => {
  it('sorts pairs, trims values, drops refresh and empty values', () => {
    expect(normaliseCacheQuery({ to: ' 2026-11-02 ', from: '2026-11-01', refresh: '1', empty: '' })).toBe(
      'from=2026-11-01&to=2026-11-02',
    )
  })

  it('is order-independent for repeated values and URLSearchParams input', () => {
    const a = normaliseCacheQuery({ location: [2, 1], minutes: 30 })
    const b = normaliseCacheQuery('minutes=30&location=1&location=2&refresh=1')
    expect(a).toBe('location=1&location=2&minutes=30')
    expect(b).toBe(a)
    expect(normaliseCacheQuery(new URLSearchParams('b=2&a=1'))).toBe('a=1&b=2')
  })
})

describe('buildCacheKey', () => {
  const base = {
    scope: 'swiftpos:sales',
    venueId: 'venue-a',
    query: { from: '2026-11-01', to: '2026-11-02' },
    fingerprint: 'http://swift-a:5080|NONE',
  }

  it('separates venue, query and connection fingerprint', () => {
    const key = buildCacheKey(base)
    expect(buildCacheKey({ ...base })).toBe(key)
    expect(buildCacheKey({ ...base, venueId: 'venue-b' })).not.toBe(key)
    expect(buildCacheKey({ ...base, query: { from: '2026-11-01', to: '2026-11-03' } })).not.toBe(key)
    expect(buildCacheKey({ ...base, fingerprint: 'http://swift-a:5080|TOKEN:abc' })).not.toBe(key)
  })

  it('ignores query ordering and the refresh bypass flag', () => {
    const key = buildCacheKey(base)
    expect(
      buildCacheKey({ ...base, query: { to: '2026-11-02', from: '2026-11-01', refresh: '1' } }),
    ).toBe(key)
  })
})

describe('createTtlCache', () => {
  it('misses then hits within the TTL and expires afterwards', async () => {
    let now = 1_000
    const cache = createTtlCache({ now: () => now })
    const loader = vi.fn(async () => ({ total: 42 }))

    const first = await cache.getOrLoad('k', 5_000, loader)
    expect(first).toEqual({ value: { total: 42 }, cached: false })
    expect(loader).toHaveBeenCalledTimes(1)

    now = 4_999
    const hit = await cache.getOrLoad('k', 5_000, loader)
    expect(hit).toEqual({ value: { total: 42 }, cached: true })
    expect(loader).toHaveBeenCalledTimes(1)

    now = 6_000
    const expired = await cache.getOrLoad('k', 5_000, loader)
    expect(expired.cached).toBe(false)
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('keeps entries separate per key', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const loaderA = vi.fn(async () => 'A')
    const loaderB = vi.fn(async () => 'B')

    expect((await cache.getOrLoad('venue-a', 1_000, loaderA)).value).toBe('A')
    expect((await cache.getOrLoad('venue-b', 1_000, loaderB)).value).toBe('B')
    expect((await cache.getOrLoad('venue-a', 1_000, loaderA)).cached).toBe(true)
    expect(loaderA).toHaveBeenCalledTimes(1)
    expect(loaderB).toHaveBeenCalledTimes(1)
  })

  it('single-flights concurrent loads for the same key', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const pending = deferred<string>()
    const loader = vi.fn(() => pending.promise)

    const first = cache.getOrLoad('k', 1_000, loader)
    const second = cache.getOrLoad('k', 1_000, loader)
    expect(loader).toHaveBeenCalledTimes(1)

    pending.resolve('shared')
    const results = await Promise.all([first, second])
    expect(results).toEqual([
      { value: 'shared', cached: false },
      { value: 'shared', cached: false },
    ])

    const third = await cache.getOrLoad('k', 1_000, loader)
    expect(third).toEqual({ value: 'shared', cached: true })
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('does not cache a rejected loader', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const failing = vi.fn(async () => {
      throw new Error('vendor down')
    })
    await expect(cache.getOrLoad('k', 1_000, failing)).rejects.toThrow('vendor down')
    expect(cache.size()).toBe(0)

    const succeeding = vi.fn(async () => 'ok')
    expect((await cache.getOrLoad('k', 1_000, succeeding)).value).toBe('ok')
    expect(succeeding).toHaveBeenCalledTimes(1)
  })

  it('does not cache a value rejected by cacheIf', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const failed = { ok: false, body: { error: 'no' } }
    const ok = { ok: true, body: { total: 1 } }
    const loader = vi
      .fn<() => Promise<{ ok: boolean }>>()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(ok)

    const first = await cache.getOrLoad('k', 1_000, loader, { cacheIf: (v) => v.ok })
    expect(first.value).toBe(failed)
    expect(cache.size()).toBe(0)

    const second = await cache.getOrLoad('k', 1_000, loader, { cacheIf: (v) => v.ok })
    expect(second.value).toBe(ok)
    const third = await cache.getOrLoad('k', 1_000, loader, { cacheIf: (v) => v.ok })
    expect(third.cached).toBe(true)
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('force bypasses a fresh hit and stores the refreshed value', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const loader = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('old')
      .mockResolvedValueOnce('new')

    await cache.getOrLoad('k', 1_000, loader)
    const forced = await cache.getOrLoad('k', 1_000, loader, { force: true })
    expect(forced).toEqual({ value: 'new', cached: false })
    expect(loader).toHaveBeenCalledTimes(2)

    const next = await cache.getOrLoad('k', 1_000, loader)
    expect(next).toEqual({ value: 'new', cached: true })
  })

  it('is bounded, pruning expired entries before evicting the oldest live one', async () => {
    let now = 0
    const cache = createTtlCache({ maxEntries: 2, now: () => now })
    const loader = vi.fn(async (value: string) => value)

    await cache.getOrLoad('a', 10_000, () => loader('a'))
    now = 5_000
    await cache.getOrLoad('b', 10_000, () => loader('b'))
    await cache.getOrLoad('c', 10_000, () => loader('c'))
    expect(cache.size()).toBe(2)

    // 'a' was the oldest and was evicted.
    const hitB = await cache.getOrLoad('b', 10_000, () => loader('b'))
    expect(hitB.cached).toBe(true)
    const missA = await cache.getOrLoad('a', 10_000, () => loader('a'))
    expect(missA.cached).toBe(false)

    // Expired entries are pruned before evicting a live entry.
    now = 20_000
    await cache.getOrLoad('fresh', 10_000, () => loader('fresh'))
    expect(cache.size()).toBe(1)
  })

  it('supports delete, clear and size', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const loader = vi.fn(async () => 'v')
    await cache.getOrLoad('k', 1_000, loader)
    expect(cache.size()).toBe(1)

    cache.delete('k')
    expect(cache.size()).toBe(0)
    expect((await cache.getOrLoad('k', 1_000, loader)).cached).toBe(false)

    cache.clear()
    expect(cache.size()).toBe(0)
  })

  it('clear() stops an in-flight pre-clear load from repopulating the cache', async () => {
    const cache = createTtlCache({ now: () => 100 })
    const pending = deferred<string>()
    const loader = vi.fn(() => pending.promise)

    const load = cache.getOrLoad('k', 1_000, loader)
    cache.clear()
    pending.resolve('stale')
    expect((await load).value).toBe('stale')
    expect(cache.size()).toBe(0)

    const fresh = vi.fn(async () => 'fresh')
    expect((await cache.getOrLoad('k', 1_000, fresh)).value).toBe('fresh')
    expect(fresh).toHaveBeenCalledTimes(1)
    expect(cache.size()).toBe(1)
  })

  it('sorts cache key pairs by code point, not locale', () => {
    // Values keep their case; code point puts 'B' (66) before 'a' (97),
    // whereas localeCompare would order them differently.
    expect(normaliseCacheQuery({ x: ['a', 'B'] })).toBe('x=B&x=a')
  })

  it('late-binds the default Date.now clock so a spy applies to an existing cache', async () => {
    const cache = createTtlCache()
    const loader = vi.fn(async () => 'v')
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      await cache.getOrLoad('k', 5_000, loader)
      nowSpy.mockReturnValue(6_001)
      expect((await cache.getOrLoad('k', 5_000, loader)).cached).toBe(false)
      expect(loader).toHaveBeenCalledTimes(2)
    } finally {
      nowSpy.mockRestore()
    }
  })
})
