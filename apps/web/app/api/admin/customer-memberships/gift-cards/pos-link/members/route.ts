import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { searchSwiftPosGiftCardMembers } from '@/lib/swiftpos-members.server'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/admin/customer-memberships/gift-cards/pos-link/members?q= —
 * cached picker search over the same read-only SwiftPOS member list as the
 * link report (#579). Filtered to mapped GIFT CARDS types, PII-stripped and
 * capped; `?q=` matches member number or type/group description. Nothing is
 * written to SwiftPOS or locally.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const query = req.nextUrl.searchParams.get('q') ?? ''
  const force = req.nextUrl.searchParams.get('refresh') === '1'
  try {
    const result = await searchSwiftPosGiftCardMembers({
      venueId: scoped.venueId,
      query,
      force,
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }
    return NextResponse.json(result, { headers: NO_STORE })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return NextResponse.json(
      { error: 'COULD NOT LOAD SWIFT POS MEMBERS' },
      { status: 500, headers: NO_STORE },
    )
  }
}
