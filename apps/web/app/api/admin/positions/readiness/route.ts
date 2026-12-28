import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { readinessSummaries } from '@/lib/position-requirements.server'
import { getAccessibleVenueIds, getManagerVenueId, isVenueLocked } from '@/lib/venue-scope'

// { positionId: { total, ready } } for the roles-list readiness badges.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'training.playbook.view')
  if (denied) return denied

  const requestedVenueId = new URL(req.url).searchParams.get('venueId')
  // A shared MANAGER's validated active-venue cookie is honoured (#422).
  const managerVenueId = getManagerVenueId(session, req)
  if (
    !isVenueLocked(session) &&
    requestedVenueId &&
    !getAccessibleVenueIds(session).includes(requestedVenueId)
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = managerVenueId ?? requestedVenueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'training.playbook.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return NextResponse.json(await readinessSummaries(venueId))
}
