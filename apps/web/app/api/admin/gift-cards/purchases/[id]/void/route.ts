import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { voidWooGiftCardPurchase } from '@/lib/gift-card-woo-purchases.server'

export const runtime = 'nodejs'

/**
 * POST /api/admin/gift-cards/purchases/[id]/void
 *
 * Manually void a purchase: an ISSUED purchase's linked card becomes VOIDED
 * (number retired; history notes SwiftPOS credit removal if it was loaded),
 * and a PENDING purchase is cancelled without consuming a number. Guard
 * `performance.giftcards.redeem` (matches existing card status edits);
 * venue-scoped, managers locked to their active venue. Refuses a card already
 * REDEEMED/EXPIRED; VOIDED is idempotent.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const requested =
    body && typeof body.venueId === 'string' && body.venueId.trim()
      ? body.venueId.trim()
      : req.nextUrl.searchParams.get('venueId')
  const scoped = requireScopedVenueId(session, req, requested)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await voidWooGiftCardPurchase(scoped.venueId, params.id, {
      actorName: session.user.name || session.user.email || session.user.id,
    })
    return NextResponse.json(result.body, { status: result.status })
  } catch (error) {
    console.error('could not void Woo gift-card purchase:', error)
    return NextResponse.json({ error: 'COULD NOT VOID PURCHASE' }, { status: 500 })
  }
}
