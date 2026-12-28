import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { issueWooGiftCardPurchase } from '@/lib/gift-card-woo-purchases.server'

export const runtime = 'nodejs'

/**
 * POST /api/admin/gift-cards/purchases/[id]/issue
 *
 * Issue the next premade card for a PAID pending Woo purchase. Guard
 * `performance.giftcards.issue`; venue-scoped (managers locked to their
 * active venue). The card gets the purchase's summed gift amount, customer
 * and message and is linked through the purchase row — `GiftCard.wooOrderId`
 * stays null. Only paid purchases can be issued; re-issuing an already issued
 * purchase is idempotent and returns its linked card.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const requested =
    body && typeof body.venueId === 'string' && body.venueId.trim()
      ? body.venueId.trim()
      : req.nextUrl.searchParams.get('venueId')
  const scoped = requireScopedVenueId(session, req, requested)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await issueWooGiftCardPurchase(scoped.venueId, params.id)
    return NextResponse.json(result.body, { status: result.status })
  } catch (error) {
    console.error('could not issue Woo gift-card purchase:', error)
    return NextResponse.json({ error: 'COULD NOT ISSUE PURCHASE' }, { status: 500 })
  }
}
