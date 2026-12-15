// Small bounded in-memory TTL cache with single-flight de-duplication for
// server-side vendor summary reads (#374).
//
// Per app instance only — a horizontally scaled deploy has one cache per
// process (no Redis / new table). Keys are opaque strings built with
// `buildCacheKey` from a scope + resolved venue + normalised query + a
// non-secret connection fingerprint. Callers must never put a raw token in a
// key. Only successful loads are cached (a rejected loader or a value failing
// `cacheIf` is never stored).

export type CacheQueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number | boolean)[]

export type CacheQueryInput =
  | URLSearchParams
  | string
  | Record<string, CacheQueryValue>

/**
 * Normalise query input into a stable `key=value&…` string: keys lowercased,
 * values trimmed, empty values dropped, `refresh` (the manual cache-bypass
 * flag) ignored, and pairs sorted so parameter order cannot create a second
 * cache key.
 */
export function normaliseCacheQuery(input: CacheQueryInput | undefined): string {
  if (!input) return ''
  const pairs: [string, string][] = []

  const push = (key: string, value: string) => {
    const k = key.trim().toLowerCase()
    const v = value.trim()
    if (!k || !v || k === 'refresh') return
    pairs.push([k, v])
  }

  if (typeof input === 'string') {
    const params = new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
    for (const [key, value] of params.entries()) push(key, value)
  } else if (input instanceof URLSearchParams) {
    for (const [key, value] of input.entries()) push(key, value)
  } else {
    for (const [key, value] of Object.entries(input)) {
      if (value === null || value === undefined) continue
      if (Array.isArray(value)) {
        for (const item of value) push(key, String(item))
      } else {
        push(key, String(value))
      }
    }
  }

  // Code-point comparison (not localeCompare) so the key is deterministic
  // regardless of the server's locale.
  pairs.sort(([ka, va], [kb, vb]) => {
    if (ka !== kb) return ka < kb ? -1 : 1
    if (va === vb) return 0
    return va < vb ? -1 : 1
  })
  return pairs
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
}

export interface CacheKeyParts {
  scope: string
  venueId: string
  query?: CacheQueryInput
  /** Non-secret connection fingerprint (base URL + auth fingerprint). */
  fingerprint?: string | null
}

/** Compose the cache key from resolved venue, normalised query and fingerprint. */
export function buildCacheKey(parts: CacheKeyParts): string {
  return [
    parts.scope.trim(),
    parts.venueId.trim(),
    normaliseCacheQuery(parts.query),
    (parts.fingerprint ?? '').trim(),
  ].join('|')
}

export interface CacheLoadOptions<T> {
  /** Skip a fresh cache hit but still store the loader's result. */
  force?: boolean
  /** Only cache when this returns true (default: cache any resolved value). */
  cacheIf?: (value: T) => boolean
}

export interface CacheLoadResult<T> {
  value: T
  /** True only when the value came from a fresh cache entry. */
  cached: boolean
}

export interface TtlCacheOptions {
  /** Maximum live entries before eviction. Default 200. */
  maxEntries?: number
  /** Injectable clock in ms. Default Date.now. */
  now?: () => number
}

export interface TtlCache {
  getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    options?: CacheLoadOptions<T>,
  ): Promise<CacheLoadResult<T>>
  delete(key: string): void
  clear(): void
  size(): number
}

interface CacheEntry {
  value: unknown
  expiresAt: number
}

export function createTtlCache(options: TtlCacheOptions = {}): TtlCache {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 200))
  // Late-bound so a test clock (fake timers / a Date.now spy) applies even to
  // module-level caches created before the test runs.
  const clock = options.now ?? (() => Date.now())
  const entries = new Map<string, CacheEntry>()
  const inFlight = new Map<string, Promise<unknown>>()
  // Bumped by clear() so a pre-clear in-flight load cannot repopulate the cache.
  let generation = 0

  function prune(now: number) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key)
    }
  }

  function store(key: string, value: unknown, ttlMs: number, now: number) {
    if (ttlMs <= 0) return
    prune(now)
    if (entries.has(key)) entries.delete(key)
    if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest !== undefined) entries.delete(oldest)
    }
    entries.set(key, { value, expiresAt: now + ttlMs })
  }

  return {
    async getOrLoad<T>(
      key: string,
      ttlMs: number,
      loader: () => Promise<T>,
      loadOptions: CacheLoadOptions<T> = {},
    ): Promise<CacheLoadResult<T>> {
      const now = clock()
      if (!loadOptions.force) {
        const hit = entries.get(key)
        if (hit) {
          if (hit.expiresAt > now) {
            return { value: hit.value as T, cached: true }
          }
          entries.delete(key)
        }
      }

      // Single-flight: concurrent callers share one loader invocation, even a
      // forced refresh, so a burst never multiplies vendor calls.
      const existing = inFlight.get(key)
      if (existing) {
        const value = (await existing) as T
        return { value, cached: false }
      }

      const startedAtGeneration = generation
      const promise = (async () => {
        const value = await loader()
        const cacheable = loadOptions.cacheIf ? loadOptions.cacheIf(value) : true
        if (cacheable && generation === startedAtGeneration) store(key, value, ttlMs, clock())
        return value
      })()
      inFlight.set(key, promise)
      try {
        const value = await promise
        return { value: value as T, cached: false }
      } finally {
        if (inFlight.get(key) === promise) inFlight.delete(key)
      }
    },

    delete(key: string) {
      entries.delete(key)
    },

    clear() {
      generation += 1
      entries.clear()
      inFlight.clear()
    },

    size() {
      return entries.size
    },
  }
}
