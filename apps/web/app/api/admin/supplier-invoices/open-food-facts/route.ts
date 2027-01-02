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
 * Every status (`found` / `no_match` / `unavailable`) returns 200 except
 * missing/inaccessible venue (400/403) and invalid inputs (400).
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.view')
  if (denied) return denied

  const url = new URL(req.url)
  const venueId = resolvePurchasingVenue(session.user, url.searchParams.get('venueId'))
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const rawCode = (url.searchParams.get('code') ?? '').trim()
  const rawQuery = (url.searchParams.get('q') ?? '').trim()
  const brand = (url.searchParams.get('brand') ?? '').trim()

  if (rawCode && rawQuery) {
    return NextResponse.json({ error: 'PROVIDE EITHER code OR q' }, { status: 400 })
  }
  if (!rawCode && !rawQuery) {
    return NextResponse.json({ error: 'code or q is required' }, { status: 400 })
  }

  if (rawCode) {
    const validated = validateBarcode(rawCode)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }
    const result = await lookupOpenFoodFacts(validated.code)
    if (result.status === 'found') {
      return NextResponse.json({
        code: validated.code,
        status: 'found',
        draft: result.draft,
        allergenInfo: mapOpenFoodFactsAllergens(result.draft.allergens).allergyInfo,
        source: 'open-food-facts',
      })
    }
    return NextResponse.json({
      code: validated.code,
      status: result.status,
      draft: null,
      allergenInfo: '',
    })
  }

  const query = buildAllergenSearchQuery([rawQuery, brand].filter(Boolean).join(' '))
  if (!query) {
    return NextResponse.json({ error: 'NO SEARCH WORDS IN THE DESCRIPTION' }, { status: 400 })
  }
  const result = await searchOpenFoodFactsByName(query)
  if (result.status === 'found') {
    return NextResponse.json({
      query,
      status: 'found',
      candidates: result.candidates.map((candidate) => ({
        ...candidate,
        allergenInfo: mapOpenFoodFactsAllergens(candidate.allergens).allergyInfo,
      })),
      source: 'open-food-facts',
    })
  }
  return NextResponse.json({ query, status: result.status, candidates: [] })
}
