import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OPEN_FOOD_FACTS_CACHE_TTL_MS,
  OPEN_FOOD_FACTS_FIELDS,
  OPEN_FOOD_FACTS_SEARCH_API_BASE,
  OPEN_FOOD_FACTS_SEARCH_FIELDS,
  OPEN_FOOD_FACTS_SEARCH_PAGE_SIZE,
  OPEN_FOOD_FACTS_TIMEOUT_MS,
  lookupOpenFoodFacts,
  openFoodFactsSearchUrl,
  openFoodFactsUrl,
  resetOpenFoodFactsCache,
  searchOpenFoodFactsByName,
} from './open-food-facts.server'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const FOUND_BODY = {
  status: 1,
  product: {
    product_name: 'Nutella',
    brands: 'Ferrero',
    quantity: '400 g',
    image_front_url: 'https://images.openfoodfacts.org/front.jpg',
    ingredients_text: 'Sugar, palm oil',
    allergens_tags: ['en:milk', 'en:nuts'],
    categories: 'Spreads',
  },
}

const CODE = '3017620422003'

describe('lookupOpenFoodFacts (#704)', () => {
  beforeEach(() => {
    resetOpenFoodFactsCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('calls the OFF v2 endpoint with fields, a descriptive User-Agent, a 6s timeout and no key', async () => {
    vi.stubEnv('APP_URL', 'https://hospo.example')
    fetchMock.mockResolvedValueOnce(jsonResponse(FOUND_BODY))

    const result = await lookupOpenFoodFacts(CODE)

    expect(result).toEqual({
      status: 'found',
      draft: {
        name: 'Nutella',
        brand: 'Ferrero',
        quantity: '400 g',
        imageUrl: 'https://images.openfoodfacts.org/front.jpg',
        ingredients: 'Sugar, palm oil',
        allergens: ['MILK', 'NUTS'],
        categories: ['Spreads'],
      },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(
      `https://world.openfoodfacts.org/api/v2/product/${CODE}.json?fields=${OPEN_FOOD_FACTS_FIELDS}`,
    )
    expect(url).not.toContain('key=')
    expect(init.method).toBe('GET')
    expect(init.headers).toEqual({
      'User-Agent': 'HospoOps/1.0 (+https://hospo.example)',
      Accept: 'application/json',
    })
    expect(init.cache).toBe('no-store')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(OPEN_FOOD_FACTS_TIMEOUT_MS).toBe(6_000)
  })

  it('falls back to a self-hosted User-Agent when APP_URL is blank', async () => {
    vi.stubEnv('APP_URL', '  ')
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 0 }))
    await lookupOpenFoodFacts(CODE)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(
      'HospoOps/1.0 (+self-hosted)',
    )
  })

  it('maps a 404 to no_match and caches it', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 404))
    const first = await lookupOpenFoodFacts(CODE, { now: 1_000 })
    expect(first).toEqual({ status: 'no_match', draft: null })

    const second = await lookupOpenFoodFacts(CODE, { now: 2_000 })
    expect(second).toEqual({ status: 'no_match', draft: null })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps status 0 to no_match and caches found results within the TTL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 0, status_verbose: 'product not found' }))
    expect(await lookupOpenFoodFacts('12345678', { now: 1_000 })).toEqual({
      status: 'no_match',
      draft: null,
    })
    await lookupOpenFoodFacts('12345678', { now: 2_000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(jsonResponse(FOUND_BODY))
    const found = await lookupOpenFoodFacts(CODE, { now: 5_000 })
    expect(found.status).toBe('found')

    const cached = await lookupOpenFoodFacts(CODE, {
      now: 5_000 + OPEN_FOOD_FACTS_CACHE_TTL_MS - 1,
    })
    expect(cached).toEqual(found)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockResolvedValueOnce(jsonResponse(FOUND_BODY))
    await lookupOpenFoodFacts(CODE, { now: 5_000 + OPEN_FOOD_FACTS_CACHE_TTL_MS })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('returns unavailable for 429, 5xx, invalid JSON, network errors and timeouts without caching', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'rate limited' }, 429))
    expect(await lookupOpenFoodFacts(CODE, { now: 1_000 })).toEqual({
      status: 'unavailable',
      draft: null,
    })
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
    expect(await lookupOpenFoodFacts(CODE, { now: 2_000 })).toEqual({
      status: 'unavailable',
      draft: null,
    })
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }))
    expect(await lookupOpenFoodFacts(CODE, { now: 3_000 })).toEqual({
      status: 'unavailable',
      draft: null,
    })
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    expect(await lookupOpenFoodFacts(CODE, { now: 4_000 })).toEqual({
      status: 'unavailable',
      draft: null,
    })
    fetchMock.mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    )
    expect(await lookupOpenFoodFacts(CODE, { now: 5_000 })).toEqual({
      status: 'unavailable',
      draft: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(5)

    // None of the failures were cached: the next call hits the network again.
    fetchMock.mockResolvedValueOnce(jsonResponse(FOUND_BODY))
    const recovered = await lookupOpenFoodFacts(CODE, { now: 6_000 })
    expect(recovered.status).toBe('found')
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('skips the network for non-GTIN codes (returns no_match)', async () => {
    for (const code of ['BARCODE-01', '', '1234567', 'not a code']) {
      expect(await lookupOpenFoodFacts(code), code).toEqual({ status: 'no_match', draft: null })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('builds the documented OFF URL', () => {
    expect(openFoodFactsUrl(CODE)).toBe(
      `https://world.openfoodfacts.org/api/v2/product/${CODE}.json?fields=${OPEN_FOOD_FACTS_FIELDS}`,
    )
    expect(OPEN_FOOD_FACTS_FIELDS).toContain('product_name')
    expect(OPEN_FOOD_FACTS_FIELDS).toContain('ingredients_text')
    expect(OPEN_FOOD_FACTS_FIELDS).toContain('allergens_tags')
    expect(OPEN_FOOD_FACTS_FIELDS).toContain('image_front_url')
  })
})

const SEARCH_BODY = {
  hits: [
    {
      code: '3017620422003',
      product_name: 'Nutella',
      brands: 'Ferrero',
      quantity: '400 g',
      allergens_tags: ['en:milk', 'en:nuts'],
    },
    {
      code: '8000500310427',
      product_name: 'Nutella Biscuits',
      brands: ['Ferrero'],
      quantity: '166 g',
      allergens_tags: ['en:milk', 'en:soybeans'],
    },
  ],
}

describe('searchOpenFoodFactsByName (#717)', () => {
  beforeEach(() => {
    resetOpenFoodFactsCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('calls Search-a-licious with page_size=5, fields, UA, timeout and no-store', async () => {
    vi.stubEnv('APP_URL', 'https://hospo.example')
    fetchMock.mockResolvedValueOnce(jsonResponse(SEARCH_BODY))

    const result = await searchOpenFoodFactsByName('  NUTELLA   hazelnut ')

    expect(result).toEqual({
      status: 'found',
      candidates: [
        {
          code: '3017620422003',
          name: 'Nutella',
          brand: 'Ferrero',
          quantity: '400 g',
          allergens: ['MILK', 'NUTS'],
        },
        {
          code: '8000500310427',
          name: 'Nutella Biscuits',
          brand: 'Ferrero',
          quantity: '166 g',
          allergens: ['MILK', 'SOYBEANS'],
        },
      ],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(
      `${OPEN_FOOD_FACTS_SEARCH_API_BASE}?q=NUTELLA%20HAZELNUT&page_size=5&fields=${OPEN_FOOD_FACTS_SEARCH_FIELDS}`,
    )
    expect(OPEN_FOOD_FACTS_SEARCH_PAGE_SIZE).toBe(5)
    expect(url).not.toContain('key=')
    expect(init.method).toBe('GET')
    expect(init.headers).toEqual({
      'User-Agent': 'HospoOps/1.0 (+https://hospo.example)',
      Accept: 'application/json',
    })
    expect(init.cache).toBe('no-store')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('maps empty hits and 404 to no_match and caches found/no_match results', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ hits: [] }, 404))
    expect(await searchOpenFoodFactsByName('WIDGET', { now: 1_000 })).toEqual({
      status: 'no_match',
      candidates: [],
    })
    await searchOpenFoodFactsByName('widget', { now: 2_000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(jsonResponse(SEARCH_BODY))
    const found = await searchOpenFoodFactsByName('NUTELLA', { now: 5_000 })
    expect(found.status).toBe('found')
    const cached = await searchOpenFoodFactsByName('  nutella ', {
      now: 5_000 + OPEN_FOOD_FACTS_CACHE_TTL_MS - 1,
    })
    expect(cached).toEqual(found)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockResolvedValueOnce(jsonResponse(SEARCH_BODY))
    await searchOpenFoodFactsByName('NUTELLA', { now: 5_000 + OPEN_FOOD_FACTS_CACHE_TTL_MS })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('returns unavailable (uncached) for 429, 503, invalid JSON, network errors and timeouts', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'rate limited' }, 429))
    expect(await searchOpenFoodFactsByName('NUTELLA', { now: 1_000 })).toEqual({
      status: 'unavailable',
      candidates: [],
    })
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 503))
    expect(await searchOpenFoodFactsByName('NUTELLA', { now: 2_000 })).toEqual({
      status: 'unavailable',
      candidates: [],
    })
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }))
    expect(await searchOpenFoodFactsByName('NUTELLA', { now: 3_000 })).toEqual({
      status: 'unavailable',
      candidates: [],
    })
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    expect(await searchOpenFoodFactsByName('NUTELLA', { now: 4_000 })).toEqual({
      status: 'unavailable',
      candidates: [],
    })
    fetchMock.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'))
    expect(await searchOpenFoodFactsByName('NUTELLA', { now: 5_000 })).toEqual({
      status: 'unavailable',
      candidates: [],
    })
    expect(fetchMock).toHaveBeenCalledTimes(5)

    fetchMock.mockResolvedValueOnce(jsonResponse(SEARCH_BODY))
    expect((await searchOpenFoodFactsByName('NUTELLA', { now: 6_000 })).status).toBe('found')
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('skips the network for an empty query and keeps search/barcode caches separate', async () => {
    expect(await searchOpenFoodFactsByName('   ')).toEqual({ status: 'no_match', candidates: [] })
    expect(await searchOpenFoodFactsByName('')).toEqual({ status: 'no_match', candidates: [] })
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(jsonResponse(FOUND_BODY))
    expect((await lookupOpenFoodFacts(CODE, { now: 1_000 })).status).toBe('found')
    fetchMock.mockResolvedValueOnce(jsonResponse(SEARCH_BODY))
    expect((await searchOpenFoodFactsByName(CODE, { now: 1_000 })).status).toBe('found')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(openFoodFactsSearchUrl('A B')).toContain('q=A%20B&page_size=5&fields=')
  })
})
