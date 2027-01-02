// Server-only Open Food Facts lookup (#704). Read-only outbound HTTP with only
// the barcode — no venue or worker data leaves the server, and nothing is
// written. Never call this from a client component; the worker route is the
// only caller.
//
// Open Food Facts requires a descriptive User-Agent and needs no API key. One
// request per lookup, 6 s timeout, no retries, `cache: 'no-store'` so the
// explicit in-memory TTL below is the only cache. A short in-memory cache keeps
// a repeated scan from hammering the API; only found/no_match are cached, never
// `unavailable` (so a transient 429/5xx can be retried).

import {
  isLookupableBarcode,
  parseOpenFoodFactsResponse,
  type OpenFoodFactsDraft,
  type OpenFoodFactsLookupResult,
} from './open-food-facts'

export type { OpenFoodFactsLookupResult } from './open-food-facts'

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

type CachedResult =
  | { status: 'found'; draft: OpenFoodFactsDraft }
  | { status: 'no_match'; draft: null }

interface CacheEntry {
  at: number
  result: CachedResult
}

const cache = new Map<string, CacheEntry>()

/** Test helper: clear the in-memory cache between cases. */
export function resetOpenFoodFactsCache(): void {
  cache.clear()
}

function buildUserAgent(): string {
  const appUrl = (process.env.APP_URL ?? '').trim() || 'self-hosted'
  return `HospoOps/1.0 (+${appUrl})`
}

function remember(code: string, at: number, result: CachedResult): void {
  if (!cache.has(code) && cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (typeof oldest === 'string') cache.delete(oldest)
  }
  cache.set(code, { at, result })
}

export function openFoodFactsUrl(code: string): string {
  return `${OPEN_FOOD_FACTS_API_BASE}/${encodeURIComponent(code)}.json?fields=${OPEN_FOOD_FACTS_FIELDS}`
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
  const cached = cache.get(code)
  if (cached && now - cached.at < OPEN_FOOD_FACTS_CACHE_TTL_MS) {
    return cached.result
  }

  try {
    const res = await fetch(openFoodFactsUrl(code), {
      method: 'GET',
      headers: {
        'User-Agent': buildUserAgent(),
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(OPEN_FOOD_FACTS_TIMEOUT_MS),
    })
    if (res.status === 404) {
      const noMatch: CachedResult = { status: 'no_match', draft: null }
      remember(code, now, noMatch)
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
      const result: CachedResult = { status: 'found', draft: parsed.draft }
      remember(code, now, result)
      return result
    }
    const noMatch: CachedResult = { status: 'no_match', draft: null }
    remember(code, now, noMatch)
    return noMatch
  } catch {
    return { status: 'unavailable', draft: null }
  }
}
