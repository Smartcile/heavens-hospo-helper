import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { buildEventData, eventInclude, logEventEvent } from '@/lib/events.server'
import { areaVisibleToVenue } from '@/lib/area-scope.server'
import { findSetupForVenue } from '@/lib/floorplan-scope.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { resolveChangedEventCustomer } from '@/lib/customer-link.server'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { staffHasPermission } from '@/lib/permissions'

type Params = { params: { id: string } }

function scope(session: { user: { venueId: string; availableVenueIds?: string[] } }) {
  return { venueId: { in: getAccessibleVenueIds(session) } }
}

/** GET /api/admin/events/[id] — one event with blocks and change requests. */
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.view')
  if (denied) return denied

  const event = await prisma.event.findFirst({
    where: { id: params.id, deletedAt: null, ...scope(session) },
    include: {
      ...eventInclude,
      changeRequests: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
      },
    },
  })
  if (!event) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (event.venueId && !(await staffHasPermission(session.user.id, event.venueId, 'events.events.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return NextResponse.json(event)
}

/** PUT /api/admin/events/[id] — partial update. */
export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.edit')
  if (denied) return denied

  const existing = await prisma.event.findFirst({
    where: { id: params.id, deletedAt: null, ...scope(session) },
    select: {
      id: true,
      status: true,
      venueId: true,
      areaId: true,
      setupId: true,
      eventDate: true,
      startTime: true,
      endTime: true,
      bookingId: true,
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      customerId: true,
      setup: { select: { areaId: true } },
    },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const { data, error } = buildEventData(body)
  if (error) return NextResponse.json({ error }, { status: 400 })

  // Customer link (#119): an explicit id must belong to this venue and skips
  // resolution; otherwise only a genuine contact change re-resolves, so a
  // post-UNLINK / unchanged save never relinks and a resolver failure keeps
  // the existing link.
  if (body.customerId !== undefined) {
    if (typeof data.customerId === 'string' && data.customerId) {
      const customer = await prisma.customer.findFirst({
        where: { id: data.customerId, venueId: existing.venueId, deletedAt: null },
        select: { id: true },
      })
      if (!customer) return NextResponse.json({ error: 'UNKNOWN CUSTOMER' }, { status: 404 })
    }
  } else {
    const link = await resolveChangedEventCustomer(existing.venueId, existing, {
      contactName: data.contactName !== undefined ? (data.contactName as string | null) : undefined,
      contactEmail: data.contactEmail !== undefined ? (data.contactEmail as string | null) : undefined,
      contactPhone: data.contactPhone !== undefined ? (data.contactPhone as string | null) : undefined,
    })
    if (link.customerId !== undefined) data.customerId = link.customerId
  }

  if (typeof data.areaId === 'string' && data.areaId) {
    if (!(await areaVisibleToVenue(data.areaId, existing.venueId))) {
      return NextResponse.json({ error: 'UNKNOWN ROOM' }, { status: 400 })
    }
  }

  // Occupancy (#305). Re-check only when the effective room/time/setup
  // actually changes, or a non-occupying status becomes occupying. A builder
  // save always sends every field, so presence alone must never re-check —
  // otherwise a clash introduced by a later sync would block unrelated notes
  // and block edits. Excludes this event and its linked Booking, so a pushed
  // BEO never blocks its own event (or vice versa).
  const nextStatus = typeof data.status === 'string' ? data.status : existing.status
  const nextDateKey =
    data.eventDate instanceof Date
      ? data.eventDate.toISOString().slice(0, 10)
      : existing.eventDate.toISOString().slice(0, 10)
  const nextStart =
    body.startTime !== undefined
      ? data.startTime == null ? null : String(data.startTime)
      : existing.startTime
  const nextEnd =
    body.endTime !== undefined
      ? data.endTime == null ? null : String(data.endTime)
      : existing.endTime
  const nextAreaId =
    data.areaId !== undefined ? (data.areaId as string | null) : existing.areaId
  // #318: the effective layout is resolved against this venue — the body's
  // choice, else the event's current one. A foreign layout never contributes a
  // room, and a body that names one is refused before any write.
  const nextSetupId =
    data.setupId !== undefined ? (data.setupId as string | null) : existing.setupId
  let nextSetupAreaId: string | null = null
  if (nextSetupId) {
    const setup = await findSetupForVenue(nextSetupId, existing.venueId)
    if (data.setupId !== undefined && !setup) {
      return NextResponse.json({ error: 'UNKNOWN LAYOUT' }, { status: 404 })
    }
    nextSetupAreaId = setup?.areaId ?? null
  }
  const existingEffectiveAreaId = existing.areaId ?? existing.setup?.areaId ?? null
  const nextEffectiveAreaId = nextAreaId ?? nextSetupAreaId
  const roomOrTimeChanged =
    nextDateKey !== existing.eventDate.toISOString().slice(0, 10) ||
    nextStart !== existing.startTime ||
    nextEnd !== existing.endTime ||
    nextEffectiveAreaId !== existingEffectiveAreaId
  const becameOccupying = !isEventOccupying(existing.status) && isEventOccupying(nextStatus)
  let occupancyStamps: OccupancyStamps | null = null
  let occupancyAreaName: string | null = null
  if (
    (roomOrTimeChanged || becameOccupying) &&
    isEventOccupying(nextStatus) &&
    nextEffectiveAreaId
  ) {
    const guard = await guardRoomOccupancy({
      areaId: nextEffectiveAreaId,
      actingVenueId: existing.venueId,
      dateKey: nextDateKey,
      startTime: nextStart,
      endTime: nextEnd,
      exclude: {
        eventIds: [existing.id],
        bookingIds: existing.bookingId ? [existing.bookingId] : [],
      },
      canOverride: await staffHasPermission(session.user.id, existing.venueId, 'bookings.bookings.override'),
      actorId: session.user.id,
      actorName: session.user.name ?? null,
      reason: body.occupancyOverrideReason,
    })
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    occupancyStamps = guard.stamps
    occupancyAreaName = guard.areaName
  }
  if (occupancyStamps) Object.assign(data, occupancyStamps)

  const event = await prisma.event.update({
    where: { id: params.id },
    data: data as Prisma.EventUncheckedUpdateInput,
    include: eventInclude,
  })

  if (typeof data.status === 'string' && data.status !== existing.status) {
    await logEventEvent(params.id, 'STATUS', `STATUS ${existing.status} → ${data.status}`)
  }
  if (occupancyStamps) {
    await logEventEvent(
      params.id,
      'OCCUPANCY_OVERRIDE',
      `ROOM OVERRIDE — ${occupancyAreaName ?? 'ROOM'} · ${occupancyStamps.occupancyOverrideReason}`,
    )
  }

  return NextResponse.json(event)
}

/** DELETE /api/admin/events/[id] — soft delete. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'events.events.delete')
  if (denied) return denied

  const existing = await prisma.event.findFirst({
    where: { id: params.id, deletedAt: null, ...scope(session) },
    select: { id: true, venueId: true },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'events.events.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.event.update({ where: { id: params.id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ ok: true })
}
