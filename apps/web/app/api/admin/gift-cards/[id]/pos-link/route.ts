import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  linkGiftCardPosMember,
  unlinkGiftCardPosMember,
} from '@/lib/swiftpos-members.server'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

/**
 * POST /api/admin/gift-cards/[id]/pos-link — persist a manual HHH card ↔
 * SwiftPOS member link (#579). Body `{ memberNumber }`. Guard
 * `performance.giftcards.redeem`. Local write only; the member is validated
 * against the cached read-only `GET /api/members` list and must belong to a
 * mapped GIFT CARDS type. Another live card claiming the member is a 409.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as { memberNumber?: unknown } | null
  try {
    const result = await linkGiftCardPosMember({
      venueId: scoped.venueId,
      cardId: params.id,
      memberNumber: body?.memberNumber,
    })
    if (!result.ok) return json({ error: result.error }, result.status)
    return json({
      success: true,
      cardId: result.cardId,
      number: result.number,
      swiftPosMemberNumber: result.swiftPosMemberNumber,
    })
  } catch {
    return json({ error: 'COULD NOT UPDATE SWIFT POS LINK' }, 500)
  }
}

/**
 * DELETE /api/admin/gift-cards/[id]/pos-link — clear a manual link (#579) so
 * matching falls back to card-number equality. Guard
 * `performance.giftcards.redeem`.
 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) {
    const res = venueScopeErrorResponse(scoped.error)
    res.headers.set('Cache-Control', 'no-store')
    return res
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await unlinkGiftCardPosMember({
      venueId: scoped.venueId,
      cardId: params.id,
    })
    if (!result.ok) return json({ error: result.error }, result.status)
    return json({
      success: true,
      cardId: result.cardId,
      number: result.number,
      swiftPosMemberNumber: null,
      unlinked: result.unlinked,
    })
  } catch {
    return json({ error: 'COULD NOT UPDATE SWIFT POS LINK' }, 500)
  }
}
