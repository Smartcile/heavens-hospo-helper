import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { loadGiftCardPosLinkReport } from '@/lib/swiftpos-members.server'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/admin/customer-memberships/gift-cards/pos-link — read-only view of
 * how the venue's gift cards map to SwiftPOS members (#540 Phase 1). Returns
 * the last-known POS category/status/balance per card (balance is null when the
 * SwiftDOSnet#85/#91 fields are absent or have no value) plus matched/unmatched
 * counts. Nothing is written to SwiftPOS or locally; `?refresh=1` bypasses the
 * ~60 s vendor cache.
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

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  try {
    const result = await loadGiftCardPosLinkReport({ venueId: scoped.venueId, force })
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }
    return NextResponse.json(result.report, { headers: NO_STORE })
  } catch {
    // Never echo internals (a DB error could contain a connection string).
    return NextResponse.json(
      { error: 'COULD NOT LOAD SWIFT POS LINK' },
      { status: 500, headers: NO_STORE },
    )
  }
}
