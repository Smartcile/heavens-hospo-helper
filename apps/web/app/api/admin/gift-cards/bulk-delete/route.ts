import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import {
  deleteGiftCards,
  GIFT_CARD_BULK_DELETE_MAX,
} from '@/lib/gift-cards'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

/**
 * POST /api/admin/gift-cards/bulk-delete — soft-delete up to 500 selected
 * cards. Only DRAFT / VOIDED cards are deleted; the rest are returned in
 * `skipped` (never auto-voided). Deleted numbers stay retired and linked
 * CustomerMembership rows are deactivated, not removed.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { cardIds?: unknown } | null
  const cardIds = body?.cardIds
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    return NextResponse.json({ error: 'Select at least one gift card' }, { status: 400 })
  }
  if (cardIds.length > GIFT_CARD_BULK_DELETE_MAX) {
    return NextResponse.json(
      { error: `Too many cards — max ${GIFT_CARD_BULK_DELETE_MAX}` },
      { status: 400 },
    )
  }

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await deleteGiftCards(scoped.venueId, cardIds)
    return NextResponse.json(result)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
