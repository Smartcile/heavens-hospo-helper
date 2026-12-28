import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { trainingStatusForVenue } from '@/lib/training-status.server'
import { resolveScopedVenueId } from '@/lib/venue-scope'

// Staff training status for the STATUS tab: on-shift staff first, traffic-light
// level per person. Computation lives in lib/training-status.server.ts (also
// used by the dashboard TRAINING widget).
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const scopedVenue = resolveScopedVenueId(
    session,
    req,
    new URL(req.url).searchParams.get('venueId'),
  )
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scopedVenue.venueId

  // Section reviews are fetched from /api/admin/section-work (the queue owns
  // the lazy reconcile) — keep this endpoint to training-status only.
  const status = await trainingStatusForVenue(venueId)
  if (!status) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  return NextResponse.json(status)
}
