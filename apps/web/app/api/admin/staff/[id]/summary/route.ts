import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { staffSummaryForVenue } from '@/lib/staff-directory.server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// Admin Team → Staff SUMMARY drawer: the identical summary the manager phone
// view shows. Venue-scoped (MANAGER locked to the active venue; ADMIN names an
// accessible venue / their active venue) and respects the same per-box
// permission stripping. Read-only — editing access stays on the ADMIN-only
// `/api/admin/staff/[id]/permissions` route.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const summary = await staffSummaryForVenue(scoped.venueId, params.id, {
    staffId: session.user.id,
    includeAdminOnly: true,
  })
  if (!summary) {
    return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404, headers: NO_STORE })
  }
  return NextResponse.json(summary, { headers: NO_STORE })
}
