import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  staffHasPermission,
  lookupOpenFoodFacts,
  searchOpenFoodFactsByName,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  lookupOpenFoodFacts: vi.fn(),
  searchOpenFoodFactsByName: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/open-food-facts.server', () => ({
  lookupOpenFoodFacts,
  searchOpenFoodFactsByName,
}))

import { GET } from './route'

function req(params: Record<string, string>) {
  const search = new URLSearchParams(params).toString()
  return new NextRequest(
    `http://localhost/api/admin/supplier-invoices/open-food-facts${search ? `?${search}` : ''}`,
  )
}

const DRAFT = {
  name: 'Nutella',
  brand: 'Ferrero',
  quantity: '400 g',
  imageUrl: 'https://images.openfoodfacts.org/front.jpg',
  ingredients: 'Sugar, palm oil',
  allergens: ['MILK', 'SOYBEANS', 'CELERY'],
  categories: ['Spreads'],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  lookupOpenFoodFacts.mockResolvedValue({ status: 'found', draft: DRAFT })
  searchOpenFoodFactsByName.mockResolvedValue({
    status: 'found',
    candidates: [
      {
        code: '3017620422003',
        name: 'Nutella',
        brand: 'Ferrero',
        quantity: '400 g',
        allergens: ['MILK', 'SOYBEANS', 'CELERY'],
      },
    ],
  })
})

describe('GET /api/admin/supplier-invoices/open-food-facts (#717)', () => {
  it('requires a session and ops.purchasing.view', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req({ venueId: 'v1', code: '3017620422003' }))).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const deniedRes = await GET(req({ venueId: 'v1', code: '3017620422003' }))
    expect(deniedRes.status).toBe(403)
    expect(deniedRes.headers.get('Cache-Control')).toBe('no-store')
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ops.purchasing.view',
    )
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()

    staffHasPermission.mockResolvedValueOnce(false)
    expect((await GET(req({ venueId: 'v1', code: '3017620422003' }))).status).toBe(403)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'ops.purchasing.view')
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('requires a venue the session can access', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(req({ venueId: 'v3', code: '3017620422003' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'venueId is required' })
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('rejects missing/ambiguous params, invalid codes and empty search queries with 400', async () => {
    expect((await GET(req({ venueId: 'v1' }))).status).toBe(400)
    expect(
      (await GET(req({ venueId: 'v1', code: '3017620422003', q: 'NUTELLA' }))).status,
    ).toBe(400)

    const badCode = await GET(req({ venueId: 'v1', code: 'ABC\u00e9' }))
    expect(badCode.status).toBe(400)
    expect(await badCode.json()).toEqual({ error: 'BARCODE MUST BE PRINTABLE ASCII' })

    // A description made only of pack tokens has no searchable words.
    const emptyQuery = await GET(req({ venueId: 'v1', q: '6X750ML' }))
    expect(emptyQuery.status).toBe(400)
    expect(await emptyQuery.json()).toEqual({ error: 'NO SEARCH WORDS IN THE DESCRIPTION' })
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
    expect(searchOpenFoodFactsByName).not.toHaveBeenCalled()
  })

  it('returns a barcode match with canonical + free-text allergenInfo and no-store', async () => {
    const res = await GET(req({ venueId: 'v1', code: ' 036000291452 ' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      code: '0036000291452',
      status: 'found',
      draft: DRAFT,
      allergenInfo: 'MILK, SOY, CELERY',
      source: 'open-food-facts',
    })
    // 12-digit UPC-A is normalised to GTIN-13 before the OFF lookup.
    expect(lookupOpenFoodFacts).toHaveBeenCalledWith('0036000291452')
    expect(searchOpenFoodFactsByName).not.toHaveBeenCalled()
  })

  it('passes a non-GTIN code through as no_match without erroring', async () => {
    lookupOpenFoodFacts.mockResolvedValueOnce({ status: 'no_match', draft: null })
    const res = await GET(req({ venueId: 'v1', code: '29208' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      code: '29208',
      status: 'no_match',
      draft: null,
      allergenInfo: '',
    })
    expect(lookupOpenFoodFacts).toHaveBeenCalledWith('29208')
  })

  it('returns 200 unavailable with null draft and no allergen prefill', async () => {
    lookupOpenFoodFacts.mockResolvedValueOnce({ status: 'unavailable', draft: null })
    const res = await GET(req({ venueId: 'v1', code: '3017620422003' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      code: '3017620422003',
      status: 'unavailable',
      draft: null,
      allergenInfo: '',
    })
  })

  it('searches by description words + brand and returns mapped candidates', async () => {
    const res = await GET(
      req({
        venueId: 'v1',
        q: 'PROSECCO PARADISE BLACK LABEL 6X750ML',
        brand: 'PARADISE',
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      query: 'PROSECCO PARADISE BLACK LABEL PARADISE',
      status: 'found',
      candidates: [
        {
          code: '3017620422003',
          name: 'Nutella',
          brand: 'Ferrero',
          quantity: '400 g',
          allergens: ['MILK', 'SOYBEANS', 'CELERY'],
          allergenInfo: 'MILK, SOY, CELERY',
        },
      ],
      source: 'open-food-facts',
    })
    expect(searchOpenFoodFactsByName).toHaveBeenCalledWith(
      'PROSECCO PARADISE BLACK LABEL PARADISE',
    )
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('returns no_match / unavailable search results with an empty candidate list', async () => {
    searchOpenFoodFactsByName.mockResolvedValueOnce({ status: 'no_match', candidates: [] })
    const noMatch = await GET(req({ venueId: 'v1', q: 'MYSTERY THING 1KG' }))
    expect(await noMatch.json()).toEqual({
      query: 'MYSTERY THING',
      status: 'no_match',
      candidates: [],
    })

    searchOpenFoodFactsByName.mockResolvedValueOnce({ status: 'unavailable', candidates: [] })
    const unavailable = await GET(req({ venueId: 'v1', q: 'MYSTERY THING' }))
    expect(await unavailable.json()).toEqual({
      query: 'MYSTERY THING',
      status: 'unavailable',
      candidates: [],
    })
  })
})
