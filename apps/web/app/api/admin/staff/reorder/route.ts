import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId } from '@/lib/venue-scope'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'

// Persist the custom Team → Staff order (#452) on `Staff.sortOrder` — one
// global order per person (shared staff included). Mirrors the position group
// reorder: only staff inside the session's venue scope are written; foreign
// and stale ids are ignored.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const body = await req.json().catch(() => null) as { venueId?: string; order?: unknown } | null
  const order = Array.isArray(body?.order)
    ? body!.order.filter((x): x is string => typeof x === 'string')
    : []
  if (order.length === 0) return NextResponse.json({ error: 'order is required' }, { status: 400 })

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const sourceVenueIds = await staffShareSourceVenueIds()

  let scopeWhere: Record<string, unknown>
  if (session.user.role === 'MANAGER') {
    const venueId = getManagerVenueId(session, req) ?? session.user.venueId
    if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
    scopeWhere = staffVenueAccessWhere([venueId], sourceVenueIds)
  } else if (body?.venueId) {
    if (!accessibleVenueIds.includes(body.venueId)) {
      return NextResponse.json({ error: 'VENUE NOT AVAILABLE TO THIS SESSION' }, { status: 403 })
    }
    scopeWhere = staffVenueAccessWhere([body.venueId], sourceVenueIds)
  } else {
    scopeWhere = staffVenueAccessWhere(accessibleVenueIds, sourceVenueIds)
  }

  const live = await prisma.staff.findMany({
    where: { deletedAt: null, ...scopeWhere },
    select: { id: true },
  })
  const liveSet = new Set(live.map((s) => s.id))

  const updates = order
    .map((id, index) => ({ id, index }))
    .filter((x) => liveSet.has(x.id))
    .map((x) => prisma.staff.update({ where: { id: x.id }, data: { sortOrder: x.index } }))

  if (updates.length > 0) await prisma.$transaction(updates)
  return NextResponse.json({ success: true })
}
