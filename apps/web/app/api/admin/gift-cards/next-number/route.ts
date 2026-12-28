import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { nextDraft, nextPremadeNumber } from '@/lib/gift-cards'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'

/**
 * GET — the next premade card that may be issued: the lowest-numbered DRAFT
 * in the current venue year or older (future-year DRAFTs wait), or null when
 * none remains. `nextNumber` previews the number the issue flow will premake
 * in the current year's series (e.g. 20260201) when no eligible draft exists.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const draft = await nextDraft(scoped.venueId)
  const nextNumber = draft?.number ?? (await nextPremadeNumber(scoped.venueId))

  return NextResponse.json({ draft, nextNumber })
}
