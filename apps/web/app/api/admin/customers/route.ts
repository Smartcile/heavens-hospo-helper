import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId, isVenueLocked } from '@/lib/venue-scope'
import { ALL_VENUES } from '@/lib/active-venue'
import { listCustomerDirectory } from '@/lib/customers.server'

/**
 * GET /api/admin/customers?venueId=&search=&showHidden=1
 *
 * The real Customer directory plus the UNLINKED BOOKINGS panel (#119). An
 * ADMIN may read one accessible venue or ALL VENUES (limited to their
 * accessible venues — never any arbitrary venueId); a MANAGER is venue-locked
 * to their effective venue. Counts are batched, caps are 500 customers / 200
 * unlinked groups.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'customers.customers.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const search = searchParams.get('search') ?? ''
  const showHidden = searchParams.get('showHidden') === '1' || searchParams.get('hidden') === '1'

  let venueId: string | null
  let venueIds: string[]
  let requested: string | null = null

  if (isVenueLocked(session)) {
    const effective = getManagerVenueId(session, req)
    if (!effective) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    venueId = effective
    venueIds = [effective]
  } else {
    const accessible = getAccessibleVenueIds(session)
    const raw = searchParams.get('venueId')?.trim() ?? ''
    requested = raw && raw !== ALL_VENUES && raw !== 'all' ? raw : null
    if (requested) {
      if (!accessible.includes(requested)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      venueId = requested
      venueIds = [requested]
    } else {
      venueId = null
      venueIds = accessible
    }
  }

  const permittedVenueIds: string[] = []
  for (const id of venueIds) {
    if (await staffHasPermission(session.user.id, id, 'customers.customers.view')) {
      permittedVenueIds.push(id)
    }
  }
  if (permittedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  venueIds = permittedVenueIds
  if (venueId && !venueIds.includes(venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const directory = await listCustomerDirectory({ venueIds, venueId, search, showHidden })
  const canEdit =
    (await canAccess(session, req, 'customers.customers.edit')) &&
    (
      await Promise.all(
        venueIds.map((id) => staffHasPermission(session.user.id, id, 'customers.customers.edit')),
      )
    ).some(Boolean)

  return NextResponse.json({
    venueId,
    customers: directory.customers,
    unlinked: directory.unlinked,
    truncated: directory.truncated,
    unlinkedTruncated: directory.unlinkedTruncated,
    canEdit,
  })
}
