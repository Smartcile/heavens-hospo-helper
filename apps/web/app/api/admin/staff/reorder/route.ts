import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId, isVenueLocked } from '@/lib/venue-scope'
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
  const rawOrder = Array.isArray(body?.order)
    ? body!.order.filter((x): x is string => typeof x === 'string')
    : []
  // Dedupe ids (first occurrence wins) so one person gets one sortOrder.
  const order = [...new Set(rawOrder)]
  if (order.length === 0) return NextResponse.json({ error: 'order is required' }, { status: 400 })

  const accessibleVenueIds = getAccessibleVenueIds(session)
  const sourceVenueIds = await staffShareSourceVenueIds()

  let scopeWhere: Prisma.StaffWhereInput
  if (isVenueLocked(session)) {
    const venueId = getManagerVenueId(session, req) ?? session.user.venueId
    if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
    if (!(await staffHasPermission(session.user.id, venueId, 'team.staff.edit'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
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

  // Assign compact 0..n-1 indices to the ids actually written (out-of-scope /
  // stale ids are ignored without leaving holes).
  const updates = order
    .filter((id) => liveSet.has(id))
    .map((id, index) => prisma.staff.update({ where: { id }, data: { sortOrder: index } }))

  if (updates.length > 0) await prisma.$transaction(updates)
  return NextResponse.json({ success: true })
}
