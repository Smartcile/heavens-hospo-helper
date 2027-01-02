import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import { validateBarcode } from '@/lib/inventory-barcodes'
import { mapOpenFoodFactsAllergens } from '@/lib/allergen-mapping'
import { buildAllergenSearchQuery } from '@/lib/open-food-facts'
import {
  lookupOpenFoodFacts,
  searchOpenFoodFactsByName,
} from '@/lib/open-food-facts.server'

const NO_STORE_HEADER = { 'Cache-Control': 'no-store' } as const

function jsonNoStore(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: NO_STORE_HEADER })
}

/**
 * GET /api/admin/supplier-invoices/open-food-facts?venueId=&code=|q=&brand= (#717)
 * Server-side Open Food Facts helper for the invoice CREATE PRODUCT form.
 * `ops.purchasing.view` required, venue-scoped. Read-only: never writes to the
 * database and never saves a product — the form shows the data for review.
 *
 *   - `code=` (GTIN-shaped supplier SKU / barcode): barcode lookup first. A
 *     non-GTIN code skips the network and returns `no_match`.
 *   - `q=` (+ optional `brand=`): best-effort name search returning candidate
 *     products so the user picks one (the top hit is never auto-applied).
 *
 * Every status (`found` / `no_match` / `unavailable`) returns 200 with
 * `Cache-Control: no-store` except missing/inaccessible venue (400/403) and
 * invalid inputs (400).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return jsonNoStore({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.purchasing.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const url = new URL(req.url)
  const venueId = resolvePurchasingVenue(session.user, url.searchParams.get('venueId'))
  if (!venueId) return jsonNoStore({ error: 'venueId is required' }, 400)
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.view'))) {
    return jsonNoStore({ error: 'Forbidden' }, 403)
  }

  const rawCode = (url.searchParams.get('code') ?? '').trim()
  const rawQuery = (url.searchParams.get('q') ?? '').trim()
  const brand = (url.searchParams.get('brand') ?? '').trim()

  if (rawCode && rawQuery) {
    return jsonNoStore({ error: 'PROVIDE EITHER code OR q' }, 400)
  }
  if (!rawCode && !rawQuery) {
    return jsonNoStore({ error: 'code or q is required' }, 400)
  }

  if (rawCode) {
    const validated = validateBarcode(rawCode)
    if (!validated.ok) {
      return jsonNoStore({ error: validated.error }, 400)
    }
    const result = await lookupOpenFoodFacts(validated.code)
    if (result.status === 'found') {
      return jsonNoStore({
        code: validated.code,
        status: 'found',
        draft: result.draft,
        allergenInfo: mapOpenFoodFactsAllergens(result.draft.allergens).allergyInfo,
        source: 'open-food-facts',
      })
    }
    return jsonNoStore({
      code: validated.code,
      status: result.status,
      draft: null,
      allergenInfo: '',
    })
  }

  const query = buildAllergenSearchQuery([rawQuery, brand].filter(Boolean).join(' '))
  if (!query) {
    return jsonNoStore({ error: 'NO SEARCH WORDS IN THE DESCRIPTION' }, 400)
  }
  const result = await searchOpenFoodFactsByName(query)
  if (result.status === 'found') {
    return jsonNoStore({
      query,
      status: 'found',
      candidates: result.candidates.map((candidate) => ({
        ...candidate,
        allergenInfo: mapOpenFoodFactsAllergens(candidate.allergens).allergyInfo,
      })),
      source: 'open-food-facts',
    })
  }
  return jsonNoStore({ query, status: result.status, candidates: [] })
}
