import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, sessionHasPermissionAnywhere, staffHasPermission } from '@/lib/permissions'
import { getManagerVenueId, getAccessibleVenueIds } from '@/lib/venue-scope'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import { expandRoomFeed } from '@/lib/calendar-feeds'
import { sharedAreaPayload } from '@/lib/room-sharing'
import {
  applyAreaCombinationSet,
  areaCombinationInclude,
  resolveCombinationComponents,
} from '@/lib/area-combinations.server'

type SessionLike = {
  user: { venueId: string; availableVenueIds: string[] }
}

function canUseVenue(session: SessionLike, venueId: string): boolean {
  return getAccessibleVenueIds(session).includes(venueId)
}

async function payloadFor(venueId: string, shareableVenueIds: string[]) {
  const areaWhere = await areaScopeWhereForVenue(venueId)
  const [areas, floorPlans, unassignedFeeds, venues] = await Promise.all([
    prisma.area.findMany({
      // Owner rooms + rooms shared into this venue, with the ROOMS scope and
      // source status enforced (#321/#322).
      where: { deletedAt: null, ...areaWhere },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        floorPlan: { select: { id: true, slug: true, name: true } },
        venue: { select: { id: true, name: true } },
        venueLinks: {
          where: { deletedAt: null },
          select: { venueId: true, isOwner: true, venue: { select: { id: true, name: true } } },
        },
        ...areaCombinationInclude,
        feeds: {
          where: { deletedAt: null },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            url: true,
            source: true,
            isActive: true,
            lastSyncedAt: true,
          },
        },
      },
    }),
    prisma.floorPlan.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true, slug: true },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    }),
    prisma.calendarFeed.findMany({
      where: { venueId, deletedAt: null, areaId: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, url: true, source: true, isActive: true, lastSyncedAt: true },
    }),
    prisma.venue.findMany({
      where: { deletedAt: null, id: { in: shareableVenueIds } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ])
  return {
    venueId,
    // #353: the payload is shaped by the privacy contract — a receiving venue
    // gets the room's exposed fields only (#321/#322), never the owner's notes,
    // iVvy room map, sharing graph or feed URLs.
    areas: areas.map((a) => {
      const isOwner = a.venueId === venueId
      return {
        ...sharedAreaPayload(a, isOwner),
        // #321: a receiving venue never gets the owner's feed URLs.
        feeds: isOwner ? a.feeds : [],
      }
    }),
    floorPlans,
    unassignedFeeds,
    venues,
  }
}

// Venue areas — created in Venue Setup. An area may have zero or more calendar
// feeds attached; imported events and manual events both resolve to an area,
// and the roster/calendar group by it.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.view')
  if (denied) return denied

  const venueId = getManagerVenueId(session, req) ?? new URL(req.url).searchParams.get('venueId') ?? session.user.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canUseVenue(session, venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return NextResponse.json(await payloadFor(venueId, getAccessibleVenueIds(session)))
}

// Create an area. A calendar URL is optional — with one, the same
// expand/validate rules as room feeds apply and the created feeds are linked
// straight to the new area.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    name?: string
    colour?: string | null
    floorPlanId?: string | null
    capacity?: number | string | null
    notes?: string | null
    url?: string | null
    ivvySpaceId?: number | string | null
    componentAreaIds?: unknown
  } | null

  const venueId = getManagerVenueId(session, req) ?? body?.venueId ?? session.user.venueId
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canUseVenue(session, venueId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const name = (body?.name ?? '').trim().toUpperCase()
  if (!name) return NextResponse.json({ error: 'AREA NAME IS REQUIRED' }, { status: 400 })

  const capacity = body?.capacity === null || body?.capacity === undefined || String(body.capacity).trim() === ''
    ? null
    : Number(body.capacity)
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) {
    return NextResponse.json({ error: 'CAPACITY MUST BE A WHOLE NUMBER' }, { status: 400 })
  }

  // A room may be created straight from an unmapped iVvy function space (#253):
  // one space maps to one room, so the mapping is written with the create.
  // The room map itself is ADMIN-only (matching the mapping PUT): a manager may
  // create a plain room, but cannot attach an iVvy space in the same action.
  const rawSpaceId = body?.ivvySpaceId
  const hasSpace =
    rawSpaceId !== null && rawSpaceId !== undefined && String(rawSpaceId).trim() !== ''
  if (hasSpace && !(await sessionHasPermissionAnywhere(session, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'ONLY A SETTINGS MANAGER CAN MAP AN IVVY SPACE' }, { status: 403 })
  }

  let ivvySpaceId: number | null = null
  if (hasSpace) {
    const parsed = Number(rawSpaceId)
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return NextResponse.json({ error: 'IVVY SPACE IDS MUST BE WHOLE NUMBERS' }, { status: 422 })
    }
    ivvySpaceId = parsed
  }

  let staleMapping: { id: string } | null = null
  if (ivvySpaceId !== null) {
    const mapped = await prisma.area.findFirst({
      where: { deletedAt: null, ivvySpaceId, ...(await areaScopeWhereForVenue(venueId)) },
      select: { id: true, name: true },
    })
    if (mapped) {
      return NextResponse.json(
        { error: `SPACE #${ivvySpaceId} IS ALREADY MAPPED TO ${mapped.name}` },
        { status: 409 },
      )
    }
    // The unique key spans soft-deleted rows, so release a stale mapping in the
    // transaction instead of letting the insert fail with a raw P2002.
    staleMapping = await prisma.area.findFirst({
      where: { venueId, ivvySpaceId, deletedAt: { not: null } },
      select: { id: true },
    })
  }

  // A combined room (#304): the component set is validated against the venue
  // and written with the area in the same transaction. Omitting the field (or
  // passing null) creates a plain room; an empty array is the same thing.
  let componentAreaIds: string[] = []
  if (body?.componentAreaIds !== undefined && body.componentAreaIds !== null) {
    const resolved = await resolveCombinationComponents({
      venueId,
      value: body.componentAreaIds,
    })
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 422 })
    componentAreaIds = resolved.ids
  }

  const url = (body?.url ?? '').trim()
  const drafts = url ? expandRoomFeed(name, url) : []
  if (url && drafts.length === 0) {
    return NextResponse.json(
      { error: 'UNSUPPORTED LINK — USE A GOOGLE CALENDAR EMBED, AN .ICS URL OR webcal:// LINK' },
      { status: 400 },
    )
  }

  if (body?.floorPlanId) {
    const plan = await prisma.floorPlan.findFirst({
      where: { id: body.floorPlanId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!plan) return NextResponse.json({ error: 'UNKNOWN FLOOR PLAN' }, { status: 400 })
  }

  const last = await prisma.area.findFirst({
    where: { venueId },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  })
  const sortOrder = (last?.sortOrder ?? -1) + 1

  const area = await prisma.$transaction(async (tx) => {
    if (staleMapping) {
      await tx.area.update({ where: { id: staleMapping.id }, data: { ivvySpaceId: null } })
    }
    const created = await tx.area.create({
      data: {
        venueId,
        name,
        colour: body?.colour?.trim() || null,
        floorPlanId: body?.floorPlanId || null,
        capacity,
        notes: body?.notes?.trim() || null,
        ivvySpaceId,
        sortOrder,
      },
    })
    // The owner link makes the shared-room union read uniform.
    await tx.areaVenue.create({ data: { areaId: created.id, venueId, isOwner: true } })
    if (componentAreaIds.length > 0) {
      await applyAreaCombinationSet(tx, created.id, componentAreaIds)
    }
    for (const draft of drafts) {
      await tx.calendarFeed.create({
        data: {
          venueId,
          areaId: created.id,
          name: draft.name,
          url: draft.url,
          source: draft.source,
          colour: created.colour,
          floorPlanId: created.floorPlanId,
          sortOrder: 0,
        },
      })
    }
    return created
  })

  return NextResponse.json({ area }, { status: 201 })
}
