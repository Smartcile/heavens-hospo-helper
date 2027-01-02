// Server-only Open Food Facts lookup (#704, extended #717). Read-only outbound
// HTTP with only a barcode, or the product description words + brand — no
// venue, staff or supplier data leaves the server, and nothing is written.
// Never call this from a client component; the worker and admin routes are the
// only callers.
//
// Open Food Facts requires a descriptive User-Agent and needs no API key. One
// request per lookup, 6 s timeout, no retries, `cache: 'no-store'` so the
// explicit in-memory TTL below is the only cache. A short in-memory cache keeps
// a repeated scan or search from hammering the API; only found/no_match are
// cached, never `unavailable` (so a transient 429/5xx can be retried).
//
// Barcode lookups use the v2 product endpoint. Name searches use
// Search-a-licious (`https://search.openfoodfacts.org/search`) — the legacy
// `/cgi/search.pl` endpoint is deprecated and 503-prone. Every lookup is
// best-effort: failures degrade to manual entry and never block saving.

import {
  isLookupableBarcode,
  parseOpenFoodFactsResponse,
  parseOpenFoodFactsSearchResponse,
  OPEN_FOOD_FACTS_SEARCH_CANDIDATE_LIMIT,
  type OpenFoodFactsCandidate,
  type OpenFoodFactsDraft,
  type OpenFoodFactsLookupResult,
  type OpenFoodFactsSearchResult,
} from './open-food-facts'

export type { OpenFoodFactsLookupResult, OpenFoodFactsSearchResult } from './open-food-facts'

export const OPEN_FOOD_FACTS_TIMEOUT_MS = 6_000
export const OPEN_FOOD_FACTS_CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX_ENTRIES = 200

export const OPEN_FOOD_FACTS_API_BASE = 'https://world.openfoodfacts.org/api/v2/product'
export const OPEN_FOOD_FACTS_FIELDS = [
  'product_name',
  'generic_name',
  'abbreviated_product_name',
  'brands',
  'quantity',
  'product_quantity',
  'product_quantity_unit',
  'image_front_url',
  'image_url',
  'ingredients_text',
  'allergens_tags',
  'allergens',
  'categories',
].join(',')

export const OPEN_FOOD_FACTS_SEARCH_API_BASE = 'https://search.openfoodfacts.org/search'
export const OPEN_FOOD_FACTS_SEARCH_PAGE_SIZE = OPEN_FOOD_FACTS_SEARCH_CANDIDATE_LIMIT
export const OPEN_FOOD_FACTS_SEARCH_FIELDS = [
  'code',
  'product_name',
  'generic_name',
  'abbreviated_product_name',
  'brands',
  'quantity',
  'product_quantity',
  'product_quantity_unit',
  'allergens_tags',
  'allergens',
].join(',')

type CachedLookup =
  | { status: 'found'; draft: OpenFoodFactsDraft }
  | { status: 'no_match'; draft: null }

type CachedSearch =
  | { status: 'found'; candidates: OpenFoodFactsCandidate[] }
  | { status: 'no_match'; candidates: [] }

interface CacheEntry<T> {
  at: number
  result: T
}

const lookupCache = new Map<string, CacheEntry<CachedLookup>>()
const searchCache = new Map<string, CacheEntry<CachedSearch>>()

/** Test helper: clear the in-memory cache between cases. */
export function resetOpenFoodFactsCache(): void {
  lookupCache.clear()
  searchCache.clear()
}

function buildUserAgent(): string {
  const appUrl = (process.env.APP_URL ?? '').trim() || 'self-hosted'
  return `HospoOps/1.0 (+${appUrl})`
}

function remember<T>(cache: Map<string, CacheEntry<T>>, key: string, at: number, result: T): void {
  if (!cache.has(key) && cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (typeof oldest === 'string') cache.delete(oldest)
  }
  cache.set(key, { at, result })
}

export function openFoodFactsUrl(code: string): string {
  return `${OPEN_FOOD_FACTS_API_BASE}/${encodeURIComponent(code)}.json?fields=${OPEN_FOOD_FACTS_FIELDS}`
}

export function openFoodFactsSearchUrl(query: string): string {
  return `${OPEN_FOOD_FACTS_SEARCH_API_BASE}?q=${encodeURIComponent(query)}&page_size=${OPEN_FOOD_FACTS_SEARCH_PAGE_SIZE}&fields=${OPEN_FOOD_FACTS_SEARCH_FIELDS}`
}

function requestInit(): RequestInit {
  return {
    method: 'GET',
    headers: {
      'User-Agent': buildUserAgent(),
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(OPEN_FOOD_FACTS_TIMEOUT_MS),
  }
}

/**
 * Look up one barcode on Open Food Facts.
 *   404 / status 0 / missing usable product → `no_match`
 *   429 / 5xx / invalid JSON / network / timeout → `unavailable`
 * Never throws. Non-GTIN codes skip the network and return `no_match`.
 */
export async function lookupOpenFoodFacts(
  rawCode: string,
  options: { now?: number } = {},
): Promise<OpenFoodFactsLookupResult> {
  const code = typeof rawCode === 'string' ? rawCode.trim() : ''
  if (!isLookupableBarcode(code)) return { status: 'no_match', draft: null }

  const now = options.now ?? Date.now()
  const cached = lookupCache.get(code)
  if (cached && now - cached.at < OPEN_FOOD_FACTS_CACHE_TTL_MS) {
    return cached.result
  }

  try {
    const res = await fetch(openFoodFactsUrl(code), requestInit())
    if (res.status === 404) {
      const noMatch: CachedLookup = { status: 'no_match', draft: null }
      remember(lookupCache, code, now, noMatch)
      return noMatch
    }
    if (!res.ok) {
      return { status: 'unavailable', draft: null }
    }
    let json: unknown
    try {
      json = await res.json()
    } catch {
      return { status: 'unavailable', draft: null }
    }
    const parsed = parseOpenFoodFactsResponse(json)
    if (parsed.status === 'found') {
      const result: CachedLookup = { status: 'found', draft: parsed.draft }
      remember(lookupCache, code, now, result)
      return result
    }
    const noMatch: CachedLookup = { status: 'no_match', draft: null }
    remember(lookupCache, code, now, noMatch)
    return noMatch
  } catch {
    return { status: 'unavailable', draft: null }
  }
}

/**
 * Search Open Food Facts by product name/brand words (Search-a-licious, #717).
 * Returns candidate products so the user can pick one — the top hit is never
 * auto-applied. Best-effort: any 429/5xx/invalid JSON/network/timeout is
 * `unavailable`, and an empty query skips the network (`no_match`).
 */
export async function searchOpenFoodFactsByName(
  rawQuery: string,
  options: { now?: number } = {},
): Promise<OpenFoodFactsSearchResult> {
  const query =
    typeof rawQuery === 'string'
      ? rawQuery.replace(/\s+/g, ' ').trim().toUpperCase()
      : ''
  if (!query) return { status: 'no_match', candidates: [] }

  const now = options.now ?? Date.now()
  const cacheKey = query.toLowerCase()
  const cached = searchCache.get(cacheKey)
  if (cached && now - cached.at < OPEN_FOOD_FACTS_CACHE_TTL_MS) {
    return cached.result
  }

  try {
    const res = await fetch(openFoodFactsSearchUrl(query), requestInit())
    if (res.status === 404) {
      const noMatch: CachedSearch = { status: 'no_match', candidates: [] }
      remember(searchCache, cacheKey, now, noMatch)
      return noMatch
    }
    if (!res.ok) {
      return { status: 'unavailable', candidates: [] }
    }
    let json: unknown
    try {
      json = await res.json()
    } catch {
      return { status: 'unavailable', candidates: [] }
    }
    const parsed = parseOpenFoodFactsSearchResponse(json)
    if (parsed.status === 'found') {
      const result: CachedSearch = { status: 'found', candidates: parsed.candidates }
      remember(searchCache, cacheKey, now, result)
      return result
    }
    const noMatch: CachedSearch = { status: 'no_match', candidates: [] }
    remember(searchCache, cacheKey, now, noMatch)
    return noMatch
  } catch {
    return { status: 'unavailable', candidates: [] }
  }
}
