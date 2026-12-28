import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { setupItemsUsableByVenue } from '@/lib/floorplan-scope.server'
import { isBookingOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { resolveBookingCustomerId } from '@/lib/customer-link.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { staffHasPermission } from '@/lib/permissions'

function timeToMins(t: string) { const [h, m] = t.split(':').map(Number); return h * 60 + m }

/*
 * Restore a soft-deleted booking, optionally reseating it.
 *
 * `tableIds` (array) replaces the booking's table rows — sending it (even
 * empty) means "seat exactly these"; omitting it keeps the old rows. Either
 * way the chosen tables are guarded against overlapping active bookings on
 * the same date, so a stale screen or a second admin cannot double-book a
 * table on restore.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'bookings.bookings.restore')
  if (denied) return denied

  const booking = await prisma.booking.findFirst({
    where: { id: params.id },
    select: {
      id: true,
      venueId: true,
      date: true,
      startTime: true,
      endTime: true,
      areaId: true,
      status: true,
      deletedAt: true,
      calendarEventId: true,
      contactName: true,
      contactPhone: true,
      contactEmail: true,
      notes: true,
      customerId: true,
      events: { select: { id: true } },
    },
  })
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, booking.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, booking.venueId, 'bookings.bookings.restore'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!booking.deletedAt) {
    return NextResponse.json({ error: 'Booking is not deleted' }, { status: 409 })
  }

  const body = await req.json().catch(() => ({}))
  const requestedIds = Array.isArray(body.tableIds)
    ? (body.tableIds as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : null

  // #318: a re-seat must use this booking venue's tables. Checked before the
  // restore writes anything; the old rows (no selection sent) are left alone.
  if (requestedIds !== null && !(await setupItemsUsableByVenue(requestedIds, booking.venueId))) {
    return NextResponse.json({ error: 'UNKNOWN TABLE' }, { status: 404 })
  }

  // Room occupancy (#305): restoring must not smuggle a booking back into an
  // occupied room. Excludes this booking and its linked Event.
  let occupancyStamps: OccupancyStamps | null = null
  if (booking.areaId && isBookingOccupying(booking.status)) {
    const guard = await guardRoomOccupancy({
      areaId: booking.areaId,
      actingVenueId: booking.venueId,
      dateKey: booking.date.toISOString().slice(0, 10),
      startTime: booking.startTime,
      endTime: booking.endTime,
      exclude: {
        bookingIds: [booking.id],
        eventIds: booking.events.map((event) => event.id),
      },
      canOverride: await staffHasPermission(session.user.id, booking.venueId, 'bookings.bookings.override'),
      actorId: session.user.id,
      actorName: session.user.name ?? null,
      reason: body.occupancyOverrideReason,
    })
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    occupancyStamps = guard.stamps
  }

  // Target tables: the explicit selection, or the old rows when no selection
  // was sent (restore keeps the original seating).
  let targetIds: string[]
  if (requestedIds !== null) {
    targetIds = requestedIds
  } else {
    const old = await prisma.bookingTable.findMany({
      where: { bookingId: params.id },
      select: { setupItemId: true },
    })
    targetIds = old.map((t) => t.setupItemId)
  }

  if (targetIds.length > 0) {
    const startMins = timeToMins(booking.startTime)
    const endMins = timeToMins(booking.endTime)

    const others = await prisma.booking.findMany({
      where: {
        deletedAt: null,
        id: { not: params.id },
        venueId: booking.venueId,
        date: booking.date,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
      include: { tables: { select: { setupItemId: true } } },
    })

    const occupied = new Set<string>()
    for (const o of others) {
      const s = timeToMins(o.startTime)
      const e = timeToMins(o.endTime)
      if (s < endMins && e > startMins) {
        for (const t of o.tables) occupied.add(t.setupItemId)
      }
    }

    const clash = targetIds.find((id) => occupied.has(id))
    if (clash) {
      return NextResponse.json({ error: 'One or more tables are no longer available — pick new tables' }, { status: 409 })
    }
  }

  // Legacy soft-deleted bookings with no customer link get linked on restore
  // (#119); an existing link (or a hold) is left alone.
  let customerId: string | null = booking.customerId ?? null
  if (!customerId) {
    customerId = await resolveBookingCustomerId(booking.venueId, {
      contactName: booking.contactName ?? null,
      contactPhone: booking.contactPhone ?? null,
      contactEmail: booking.contactEmail ?? null,
      notes: booking.notes ?? null,
    })
  }

  await prisma.$transaction([
    prisma.booking.update({
      where: { id: params.id },
      data: {
        deletedAt: null,
        ...(occupancyStamps ?? {}),
        ...(customerId && !booking.customerId ? { customerId } : {}),
      },
    }),
    // Restore puts the booking's calendar entry back. The conditional
    // `deletedAt: { not: null }` leaves a live event untouched, and the event
    // is never regenerated — manual edits survive (#292).
    ...(booking.calendarEventId
      ? [prisma.calendarEvent.updateMany({
          where: {
            id: booking.calendarEventId,
            source: 'MANUAL',
            deletedAt: { not: null },
          },
          data: { deletedAt: null },
        })]
      : []),
    ...(requestedIds !== null
      ? [
          prisma.bookingTable.deleteMany({ where: { bookingId: params.id } }),
          ...(requestedIds.length > 0
            ? [prisma.bookingTable.createMany({
                data: requestedIds.map((setupItemId) => ({ bookingId: params.id, setupItemId })),
              })]
            : []),
        ]
      : []),
  ])

  const restored = await prisma.booking.findFirst({
    where: { id: params.id },
    include: {
      tables: { include: { setupItem: { select: { id: true, assignedNumber: true, label: true } } } },
      service: { select: { id: true, name: true } },
    },
  })

  return NextResponse.json(restored)
}
