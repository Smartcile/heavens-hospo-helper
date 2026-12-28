import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getManagerVenueId, getAccessibleVenueIds } from '@/lib/venue-scope'
import { isHumanRoomName } from '@/lib/room-names'
import { detachAreaCombinationLinks } from '@/lib/area-combinations.server'
import { recordVenueShareEvent } from '@/lib/venue-sharing.server'

type SessionLike = {
  user: { venueId: string; availableVenueIds: string[] }
}

function canUseVenue(session: SessionLike, venueId: string): boolean {
  return getAccessibleVenueIds(session).includes(venueId)
}

// Rooms created by the old boot migration from calendar identifiers. Listing
// them is what lets an admin clean up without hunting through the room picker.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.view')
  if (denied) return denied

  const venueId =
    getManagerVenueId(session, req) ??
    new URL(req.url).searchParams.get('venueId') ??
    session.user.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canUseVenue(session, venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const areas = await prisma.area.findMany({
    where: { venueId, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      _count: {
        select: {
          feeds: { where: { deletedAt: null } },
          events: { where: { deletedAt: null } },
        },
      },
    },
  })

  const rooms = areas
    .filter((a) => !isHumanRoomName(a.name))
    .map((a) => ({ id: a.id, name: a.name, feedCount: a._count.feeds, eventCount: a._count.events }))

  return NextResponse.json({ venueId, rooms })
}

// REHOME moves the junk room's feeds and events to a real room, then removes
// it. REMOVE leaves the calendars unassigned (and dismissed, so they never
// become a room again).
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    areaId?: string
    action?: string
    targetAreaId?: string | null
  } | null
  if (!body?.areaId) return NextResponse.json({ error: 'AREA ID IS REQUIRED' }, { status: 400 })

  const venueId = getManagerVenueId(session, req) ?? body.venueId ?? session.user.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canUseVenue(session, venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const area = await prisma.area.findFirst({
    where: { id: body.areaId, venueId, deletedAt: null },
    select: { id: true, name: true },
  })
  if (!area) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const sharedVenueIds = (
    await prisma.areaVenue.findMany({
      where: { areaId: area.id, isOwner: false, deletedAt: null },
      select: { venueId: true },
    })
  ).map((link) => link.venueId)
  const auditDetach = async () => {
    for (const targetVenueId of sharedVenueIds) {
      await recordVenueShareEvent({
        sourceVenueId: venueId,
        targetVenueId,
        scope: 'ROOMS',
        action: 'REVOKE',
        itemCount: 1,
        reason: 'ROOM REMOVED',
        session,
      })
    }
  }

  if (body.action === 'REHOME') {
    if (!body.targetAreaId) return NextResponse.json({ error: 'CHOOSE A ROOM TO MOVE TO' }, { status: 400 })
    if (body.targetAreaId === area.id) {
      return NextResponse.json({ error: 'CHOOSE A DIFFERENT ROOM' }, { status: 400 })
    }
    const target = await prisma.area.findFirst({
      where: { id: body.targetAreaId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!target) return NextResponse.json({ error: 'UNKNOWN TARGET ROOM' }, { status: 400 })

    const result = await prisma.$transaction(async (tx) => {
      const detached = await detachAreaCombinationLinks(tx, area.id)
      await tx.areaVenue.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { deletedAt: new Date() },
      })
      const feeds = await tx.calendarFeed.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { areaId: target.id, roomDismissed: false },
      })
      const events = await tx.calendarEvent.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { areaId: target.id },
      })
      await tx.area.update({ where: { id: area.id }, data: { deletedAt: new Date(), isActive: false } })
      return { detached, movedFeeds: feeds.count, movedEvents: events.count }
    })
    await auditDetach()
    return NextResponse.json({
      success: true,
      action: 'REHOME',
      movedFeeds: result.movedFeeds,
      movedEvents: result.movedEvents,
      ...result.detached,
    })
  }

  if (body.action === 'REMOVE') {
    const detached = await prisma.$transaction(async (tx) => {
      const result = await detachAreaCombinationLinks(tx, area.id)
      await tx.areaVenue.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { deletedAt: new Date() },
      })
      await tx.calendarFeed.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { areaId: null, roomDismissed: true },
      })
      await tx.calendarEvent.updateMany({
        where: { areaId: area.id, deletedAt: null },
        data: { areaId: null },
      })
      await tx.area.update({ where: { id: area.id }, data: { deletedAt: new Date(), isActive: false } })
      return result
    })
    await auditDetach()
    return NextResponse.json({ success: true, action: 'REMOVE', ...detached })
  }

  return NextResponse.json({ error: 'ACTION MUST BE REHOME OR REMOVE' }, { status: 400 })
}
