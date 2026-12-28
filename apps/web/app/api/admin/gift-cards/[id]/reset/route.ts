import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resetGiftCardToDraft } from '@/lib/gift-cards'

/**
 * POST /api/admin/gift-cards/:id/reset
 *
 * Return an issued/voided card to a blank DRAFT so it can be sold/issued again
 * with the SAME number: clears amount, customer fields, message, PDF and the
 * linked order; keeps the number and the FULL history (a RESET event is
 * appended — history is never removed). Cards involved in a replacement chain
 * (either side) are retired for good and cannot be reset — their numbers are
 * out of circulation on purpose.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await resetGiftCardToDraft(scoped.venueId, params.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  return NextResponse.json(result.card)
}
