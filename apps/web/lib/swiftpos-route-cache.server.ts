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
/** Guest covers stay stable for about a minute; repeated Settings/Metrics reads share one call. */
export const SWIFTPOS_COVERS_CACHE_TTL_MS = 60_000
export const SWIFTPOS_DOCKETS_CACHE_TTL_MS = 4_000
/** Live staff widget POS pull (clerk sales + lookups) — shares the ~60 s cadence (#369). */
export const SWIFTPOS_LIVE_STAFF_CACHE_TTL_MS = 60_000
/** SwiftPOS time clocks (#397): short shared vendor read; the local import runs after the cache. */
export const SWIFTPOS_TIMECLOCK_CACHE_TTL_MS = 15_000
/**
 * Best-effort `/api/health` probe cached just behind the dockets read (#312).
 * 10 s keeps several 5 s-polling browsers from multiplying the probe while the
 * source state still updates on the next docket cache miss.
 */
export const SWIFTPOS_DOCKETS_HEALTH_CACHE_TTL_MS = 10_000
/** SwiftPOS master-group options for the attribution editor (#482); the product master rarely changes. */
export const SWIFTPOS_MASTER_GROUPS_CACHE_TTL_MS = 5 * 60_000
/** SwiftPOS member master (#540 Phase 1); a live read shared for ~60 s like sales/covers. */
export const SWIFTPOS_MEMBERS_CACHE_TTL_MS = 60_000
/** SwiftPOS member type/status labels for the mapping editor (#550); the master rarely changes. */
export const SWIFTPOS_MEMBER_LOOKUPS_CACHE_TTL_MS = 5 * 60_000
/** SwiftPOS media/product/type lookups for the gift-card mapping editor (#568); rare master changes. */
export const SWIFTPOS_GIFT_CARD_LOOKUPS_CACHE_TTL_MS = 5 * 60_000
/**
 * SwiftPOS product catalogue for docket print-group resolution (#630) — a
 * short shared cache so the 5 s docket poll never multiplies vendor product
 * calls; a failed read is cached briefly too (fail-soft, empty rows).
 */
export const SWIFTPOS_PRODUCT_CATALOGUE_CACHE_TTL_MS = 60_000

export const swiftPosSalesCache = createTtlCache()
export const swiftPosCoversCache = createTtlCache()
export const swiftPosDocketsCache = createTtlCache()
export const swiftPosDocketsHealthCache = createTtlCache()
export const swiftPosLiveStaffCache = createTtlCache()
export const swiftPosTimeClockCache = createTtlCache()
export const swiftPosMasterGroupsCache = createTtlCache()
export const swiftPosMembersCache = createTtlCache()
export const swiftPosMemberLookupsCache = createTtlCache()
export const swiftPosGiftCardLookupsCache = createTtlCache()
export const swiftPosProductCatalogueCache = createTtlCache()

/** Test helper — module-level caches must not leak between route tests. */
export function resetSwiftPosRouteCaches(): void {
  swiftPosSalesCache.clear()
  swiftPosCoversCache.clear()
  swiftPosDocketsCache.clear()
  swiftPosDocketsHealthCache.clear()
  swiftPosLiveStaffCache.clear()
  swiftPosTimeClockCache.clear()
  swiftPosMasterGroupsCache.clear()
  swiftPosMembersCache.clear()
  swiftPosMemberLookupsCache.clear()
  swiftPosGiftCardLookupsCache.clear()
  swiftPosProductCatalogueCache.clear()
}
