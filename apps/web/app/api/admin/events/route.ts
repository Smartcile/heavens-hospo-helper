import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { EVENT_STATUS_VALUES, buildEventData, eventInclude } from '@/lib/events.server'
import { areaVisibleToVenue } from '@/lib/area-scope.server'
import { findSetupForVenue, type VenueSetup } from '@/lib/floorplan-scope.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveEventCustomerId } from '@/lib/customer-link.server'
import { staffHasPermission } from '@/lib/permissions'

/** GET /api/admin/events — list events for a venue, optionally date/status filtered. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const params = new URL(req.url).searchParams
  const scope = resolveVenueScopeIds(session, params.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'events.events.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const venueId = venueIdFilter(scope.venueIds)
  const status = params.get('status')
  const from = params.get('from')
  const to = params.get('to')
  const q = params.get('q')

  const events = await prisma.event.findMany({
    where: {
      deletedAt: null,
      venueId,
      ...(status && (EVENT_STATUS_VALUES as readonly string[]).includes(status)
        ? { status: status as (typeof EVENT_STATUS_VALUES)[number] }
        : {}),
      ...(from || to
        ? {
            eventDate: {
              ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}),
              ...(to ? { lte: new Date(`${to}T00:00:00Z`) } : {}),
            },
          }
        : {}),
      ...(q ? { name: { contains: q, mode: 'insensitive' as const } } : {}),
    },
    include: {
      customer: { select: { id: true, name: true } },
      menu: { select: { id: true, name: true } },
      setup: { select: { id: true, name: true } },
      blocks: {
        where: { deletedAt: null },
        select: { id: true, type: true, title: true, config: true, sortOrder: true },
        orderBy: { sortOrder: 'asc' },
      },
      _count: { select: { changeRequests: { where: { status: 'PENDING', deletedAt: null } } } },
    },
    orderBy: [{ eventDate: 'desc' }, { startTime: 'asc' }],
  })

  return NextResponse.json(events)
}

/** POST /api/admin/events — create an event. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.create')
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'events.events.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scoped.venueId

  const { data, error } = buildEventData(body)
  if (error) return NextResponse.json({ error }, { status: 400 })
  if (!data.name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  if (!data.eventDate) return NextResponse.json({ error: 'Event date is required' }, { status: 400 })

  if (typeof data.areaId === 'string' && data.areaId) {
    if (!(await areaVisibleToVenue(data.areaId, scopedVenueId))) {
      return NextResponse.json({ error: 'UNKNOWN ROOM' }, { status: 400 })
    }
  }

  // #318: the chosen layout must belong to this venue or to a room explicitly
  // shared into it — a foreign layout would seat the event on another venue's
  // tables.
  let chosenSetup: VenueSetup | null = null
  if (typeof data.setupId === 'string' && data.setupId) {
    chosenSetup = await findSetupForVenue(data.setupId, scopedVenueId)
    if (!chosenSetup) return NextResponse.json({ error: 'UNKNOWN LAYOUT' }, { status: 404 })
  }

  // Occupancy (#305): a room resolves from the explicit area or the chosen
  // setup. DRAFT/no-room creation stays free; a CONFIRMED create checks. The
  // check runs before any write.
  let resolvedAreaId = typeof data.areaId === 'string' ? data.areaId : null
  if (!resolvedAreaId && chosenSetup) {
    resolvedAreaId = chosenSetup.areaId
  }

  let occupancyStamps: OccupancyStamps | null = null
  let occupancyAreaName: string | null = null
  if (
    resolvedAreaId &&
    typeof data.status === 'string' &&
    isEventOccupying(data.status)
  ) {
    const guard = await guardRoomOccupancy({
      areaId: resolvedAreaId,
      actingVenueId: scoped.venueId,
      dateKey: (data.eventDate as Date).toISOString().slice(0, 10),
      startTime: data.startTime == null ? null : String(data.startTime),
      endTime: data.endTime == null ? null : String(data.endTime),
      canOverride: await staffHasPermission(session.user.id, scoped.venueId, 'bookings.bookings.override'),
      actorId: session.user.id,
      actorName: session.user.name ?? null,
      reason: body.occupancyOverrideReason,
    })
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    occupancyStamps = guard.stamps
    occupancyAreaName = guard.areaName
  }

  // Customer link (#119): an explicit id must belong to this venue and skips
  // resolution; otherwise resolve best-effort from the event's contact fields.
  if (body.customerId !== undefined) {
    if (typeof data.customerId === 'string' && data.customerId) {
      const customer = await prisma.customer.findFirst({
        where: { id: data.customerId, venueId: scopedVenueId, deletedAt: null },
        select: { id: true },
      })
      if (!customer) return NextResponse.json({ error: 'UNKNOWN CUSTOMER' }, { status: 404 })
    }
  } else {
    const customerId = await resolveEventCustomerId(scopedVenueId, {
      contactName: typeof data.contactName === 'string' ? data.contactName : null,
      contactEmail: typeof data.contactEmail === 'string' ? data.contactEmail : null,
      contactPhone: typeof data.contactPhone === 'string' ? data.contactPhone : null,
    })
    data.customerId = customerId
  }

  const history: Array<{ at: string; type: string; note: string }> = [
    { at: new Date().toISOString(), type: 'CREATED', note: 'EVENT CREATED' },
  ]
  if (occupancyStamps) {
    history.push({
      at: occupancyStamps.occupancyOverrideAt.toISOString(),
      type: 'OCCUPANCY_OVERRIDE',
      note: `ROOM OVERRIDE — ${occupancyAreaName ?? resolvedAreaId ?? ''} · ${occupancyStamps.occupancyOverrideReason}`,
    })
  }

  const event = await prisma.event.create({
    data: {
      ...(data as Prisma.EventUncheckedCreateInput),
      ...(occupancyStamps ?? {}),
      venueId: scopedVenueId,
      history: history as Prisma.InputJsonValue,
    },
    include: eventInclude,
  })

  return NextResponse.json(event, { status: 201 })
}
