import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, lookupOpenFoodFacts } = vi.hoisted(() => ({
  prisma: { inventoryItemBarcode: { findFirst: vi.fn() } },
  getWorkerSession: vi.fn(),
  lookupOpenFoodFacts: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/open-food-facts.server', () => ({ lookupOpenFoodFacts }))

import { GET } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const lookup = (code?: string) =>
  new NextRequest(
    `http://localhost/api/worker/inventory/open-food-facts${code === undefined ? '' : `?code=${encodeURIComponent(code)}`}`,
  )

const DRAFT = {
  name: 'Nutella',
  brand: 'Ferrero',
  quantity: '400 g',
  imageUrl: 'https://images.openfoodfacts.org/front.jpg',
  ingredients: 'Sugar, palm oil',
  allergens: ['MILK', 'NUTS'],
  categories: ['Spreads'],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  prisma.inventoryItemBarcode.findFirst.mockResolvedValue(null)
  lookupOpenFoodFacts.mockResolvedValue({ status: 'found', draft: DRAFT })
})

describe('GET /api/worker/inventory/open-food-facts (#704)', () => {
  it('requires worker.inventory.edit and a session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET(lookup('3017620422003'))).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await GET(lookup('3017620422003'))).status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.edit')
    expect(prisma.inventoryItemBarcode.findFirst).not.toHaveBeenCalled()
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('rejects a missing or invalid code with 400', async () => {
    for (const code of [undefined, '', '   ', 'ABC\u00E9']) {
      expect((await GET(lookup(code))).status, String(code)).toBe(400)
    }
    expect(prisma.inventoryItemBarcode.findFirst).not.toHaveBeenCalled()
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('returns 409 BARCODE_IN_USE with the existing item for a live duplicate code (no OFF call)', async () => {
    prisma.inventoryItemBarcode.findFirst.mockResolvedValue({
      code: '0036000291452',
      inventoryItem: { id: 'i9', name: 'COLA' },
    })

    // 12-digit UPC-A normalises to GTIN-13 before the duplicate lookup.
    const res = await GET(lookup('036000291452'))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      item: { id: 'i9', name: 'COLA' },
    })
    expect(prisma.inventoryItemBarcode.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        code: '0036000291452',
        deletedAt: null,
        inventoryItem: { deletedAt: null },
      },
      select: {
        code: true,
        inventoryItem: { select: { id: true, name: true } },
      },
    })
    expect(lookupOpenFoodFacts).not.toHaveBeenCalled()
  })

  it('returns a found draft with the OFF source', async () => {
    const res = await GET(lookup(' 3017620422003 '))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      code: '3017620422003',
      status: 'found',
      draft: DRAFT,
      source: 'open-food-facts',
    })
    expect(lookupOpenFoodFacts).toHaveBeenCalledWith('3017620422003')
  })

  it('returns 200 no_match and unavailable with a null draft', async () => {
    lookupOpenFoodFacts.mockResolvedValueOnce({ status: 'no_match', draft: null })
    const noMatch = await GET(lookup('12345678'))
    expect(noMatch.status).toBe(200)
    expect(await noMatch.json()).toEqual({
      code: '12345678',
      status: 'no_match',
      draft: null,
    })

    lookupOpenFoodFacts.mockResolvedValueOnce({ status: 'unavailable', draft: null })
    const unavailable = await GET(lookup('12345678'))
    expect(unavailable.status).toBe(200)
    expect(await unavailable.json()).toEqual({
      code: '12345678',
      status: 'unavailable',
      draft: null,
    })
  })
})
