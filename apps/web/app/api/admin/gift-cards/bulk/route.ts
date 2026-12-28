import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { premadeCards } from '@/lib/gift-cards'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.redeem')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as { count?: unknown; year?: unknown } | null
  const count = body?.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1000) {
    return NextResponse.json(
      { error: 'Count must be a whole number between 1 and 1000' },
      { status: 400 },
    )
  }

  const rawYear = body?.year
  let year: number | undefined
  if (rawYear !== undefined && rawYear !== null && rawYear !== '') {
    if (typeof rawYear !== 'number' || !Number.isInteger(rawYear)) {
      return NextResponse.json({ error: 'YEAR MUST BE A WHOLE NUMBER' }, { status: 400 })
    }
    year = rawYear
  }

  const scoped = requireScopedVenueId(session, req)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.redeem'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const numbers = await premadeCards(scoped.venueId, count, 0, year)
    return NextResponse.json({ numbers, count: numbers.length }, { status: 201 })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
