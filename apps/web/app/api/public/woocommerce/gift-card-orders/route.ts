import { NextRequest, NextResponse } from 'next/server'
import { venueFromApiKey } from '@/lib/public-api'
import {
  parseGiftCardWooOrderPayload,
  WOO_PURCHASE_MAX_BODY_BYTES,
} from '@/lib/gift-card-woo-purchases'
import { upsertWooGiftCardPurchase } from '@/lib/gift-card-woo-purchases.server'

export const runtime = 'nodejs'

/**
 * POST /api/public/woocommerce/gift-card-orders
 *
 * Direct push from the HOSPO OPS WordPress plugin for an order containing
 * products from the venue's linked GIFT CARDS category. Auth: the venue's API
 * key (Bearer). The body is strictly validated, capped, and applied
 * idempotently by `(venueId, wooOrderId)` — paid/unpaid/status-change pushes
 * keep a pending purchase up to date; cancel/full-refund cancels a pending
 * purchase or voids the issued card; partial refunds only flag review.
 * Nothing is ever written back to WooCommerce.
 */
export async function POST(req: NextRequest) {
  const venue = await venueFromApiKey(req)
  if (!venue) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const declared = Number(req.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > WOO_PURCHASE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'PAYLOAD TOO LARGE' }, { status: 413 })
  }

  let rawText: string
  try {
    rawText = await req.text()
  } catch {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  if (Buffer.byteLength(rawText, 'utf8') > WOO_PURCHASE_MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'PAYLOAD TOO LARGE' }, { status: 413 })
  }

  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch {
    return NextResponse.json({ error: 'INVALID JSON BODY' }, { status: 400 })
  }

  const parsed = parseGiftCardWooOrderPayload(raw)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })

  try {
    const result = await upsertWooGiftCardPurchase(venue.id, parsed.payload)
    return NextResponse.json({
      ok: true,
      outcome: result.outcome,
      id: result.purchase.id,
      status: result.purchase.status,
      paid: result.purchase.paid,
      amount: result.purchase.amount,
      cardAction: result.cardAction,
    })
  } catch (error) {
    console.error('gift card WooCommerce purchase push failed:', error)
    return NextResponse.json({ error: 'COULD NOT SAVE PURCHASE' }, { status: 500 })
  }
}
