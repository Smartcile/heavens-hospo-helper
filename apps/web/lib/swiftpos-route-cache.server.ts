// Route-level short TTL caches for SwiftPOS vendor reads (#374).
//
// Sales summaries are shared for ~60 s and live kitchen dockets for ~4 s, so
// several managers polling the dashboard / dockets tab do not multiply vendor
// calls. The cache is per app process (no Redis / new table); keys are built
// from the resolved venue + normalised query + a non-secret connection
// fingerprint so a token/mode change always misses.
//
// Server-only: imported by route handlers, never client components.

import { createTtlCache } from '@/lib/server-ttl-cache'

export const SWIFTPOS_SALES_CACHE_TTL_MS = 60_000
export const SWIFTPOS_DOCKETS_CACHE_TTL_MS = 4_000

export const swiftPosSalesCache = createTtlCache()
export const swiftPosDocketsCache = createTtlCache()

/** Test helper — module-level caches must not leak between route tests. */
export function resetSwiftPosRouteCaches(): void {
  swiftPosSalesCache.clear()
  swiftPosDocketsCache.clear()
}
