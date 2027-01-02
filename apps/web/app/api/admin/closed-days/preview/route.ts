import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { isValidDateKey } from '@/lib/closed-days'
import { previewClosureImpact } from '@/lib/closed-days.server'
import { canReadClosedDays } from '@/lib/closed-days-access.server'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

/** GET /api/admin/closed-days/preview?venueId=&date= — closure + impact counts. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const params = new URL(req.url).searchParams
  const scoped = resolveScopedVenueId(session, req, params.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await canReadClosedDays(session.user.id, scoped.venueId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const date = params.get('date')
  if (!isValidDateKey(date)) {
    return NextResponse.json({ error: 'INVALID DATE' }, { status: 400 })
  }

  const preview = await previewClosureImpact(scoped.venueId, date)
  return NextResponse.json(preview)
}
