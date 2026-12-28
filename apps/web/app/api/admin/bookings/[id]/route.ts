import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess } from '@/lib/permissions'
import { areaVisibleToVenue } from '@/lib/area-scope.server'
import { setupItemsUsableByVenue } from '@/lib/floorplan-scope.server'
import { isBookingOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { bookingContactIdentity, hasContactIdentity } from '@/lib/customer-link'
import { resolveBookingCustomerId } from '@/lib/customer-link.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { staffHasPermission } from '@/lib/permissions'

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // PUT covers both editing a booking and changing its status — either grant suffices.
  const editOk = await canAccess(session, req, 'bookings.bookings.edit')
  const statusOk = await canAccess(session, req, 'bookings.bookings.status')
  if (!editOk && !statusOk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const booking = await prisma.booking.findFirst({
    where: { id: params.id, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      date: true,
      startTime: true,
      endTime: true,
      areaId: true,
      status: true,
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

  const body = await req.json()
  const data: Record<string, unknown> = {}
  if (body.contactName !== undefined) data.contactName = String(body.contactName).toUpperCase().trim()
  if (body.contactPhone !== undefined) data.contactPhone = body.contactPhone || null
  if (body.contactEmail !== undefined) data.contactEmail = body.contactEmail || null
  // Re-resolve the customer only when the contact identity actually changed
  // (#119). A status-only PUT or a post-UNLINK save must not silently re-link
  // the booking; editing the phone is the deliberate split path.
  if (body.contactName !== undefined || body.contactPhone !== undefined || body.contactEmail !== undefined) {
    const nextName = body.contactName !== undefined ? String(body.contactName).toUpperCase().trim() : booking.contactName
    const nextPhone = body.contactPhone !== undefined ? (body.contactPhone || null) : booking.contactPhone
    const nextEmail = body.contactEmail !== undefined ? (body.contactEmail || null) : booking.contactEmail
    const contactChanged =
      nextName !== booking.contactName ||
      (nextPhone ?? null) !== (booking.contactPhone ?? null) ||
      (nextEmail ?? null) !== (booking.contactEmail ?? null)
    if (contactChanged) {
      const identity = bookingContactIdentity({
        contactName: nextName,
        contactPhone: nextPhone,
        contactEmail: nextEmail,
      })
      if (!hasContactIdentity(identity)) {
        // Genuinely empty contact → clear the link.
        data.customerId = null
      } else {
        const effectiveNotes = body.notes !== undefined ? (body.notes || null) : booking.notes
        const resolved = await resolveBookingCustomerId(booking.venueId, {
          contactName: nextName,
          contactPhone: nextPhone,
          contactEmail: nextEmail,
          notes: effectiveNotes,
        })
        // Best-effort: only write when resolved so a transient failure keeps
        // the existing link (same rule as the event PUT #119).
        if (resolved) data.customerId = resolved
      }
    }
  }
  if (body.partySize !== undefined) data.partySize = parseInt(String(body.partySize)) || 0
  if (body.date !== undefined) data.date = new Date(body.date)
  if (body.startTime !== undefined) data.startTime = body.startTime
  if (body.endTime !== undefined) data.endTime = body.endTime
  if (body.status !== undefined) data.status = body.status
  if (body.notes !== undefined) data.notes = body.notes || null
  if (body.source !== undefined) data.source = body.source
  if (body.serviceId !== undefined) data.serviceId = body.serviceId || null
  if (body.areaId !== undefined) {
    const areaId = typeof body.areaId === 'string' && body.areaId.trim() ? body.areaId.trim() : null
    if (areaId && !(await areaVisibleToVenue(areaId, booking.venueId))) {
      return NextResponse.json({ error: 'UNKNOWN ROOM' }, { status: 400 })
    }
    data.areaId = areaId
  }

  // Room occupancy (#305). Re-check only when the room/time actually changes,
  // or a non-occupying booking becomes occupying; notes/contact-only edits and
  // in-occupying status moves (e.g. CONFIRMED → SEATED) do not re-check, so an
  // iVvy change can never lock routine floor edits. The booking's own linked
  // Event is excluded in both directions so a pushed BEO never blocks its own
  // booking.
  const nextDateKey =
    data.date instanceof Date
      ? data.date.toISOString().slice(0, 10)
      : booking.date.toISOString().slice(0, 10)
  const nextStart =
    body.startTime !== undefined
      ? body.startTime == null ? null : String(body.startTime)
      : booking.startTime
  const nextEnd =
    body.endTime !== undefined
      ? body.endTime == null ? null : String(body.endTime)
      : booking.endTime
  const nextAreaId = data.areaId !== undefined ? (data.areaId as string | null) : booking.areaId
  const roomOrTimeChanged =
    (body.date !== undefined && nextDateKey !== booking.date.toISOString().slice(0, 10)) ||
    (body.startTime !== undefined && nextStart !== booking.startTime) ||
    (body.endTime !== undefined && nextEnd !== booking.endTime) ||
    (body.areaId !== undefined && nextAreaId !== booking.areaId)
  const nextStatus = body.status !== undefined ? String(body.status) : booking.status
  const becameOccupying = !isBookingOccupying(booking.status) && isBookingOccupying(nextStatus)
  const shouldCheck =
    (roomOrTimeChanged || becameOccupying) && isBookingOccupying(nextStatus)
  let occupancyStamps: OccupancyStamps | null = null
  if (shouldCheck && nextAreaId) {
    const guard = await guardRoomOccupancy({
      areaId: nextAreaId,
      actingVenueId: booking.venueId,
      dateKey: nextDateKey,
      startTime: nextStart,
      endTime: nextEnd,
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
  if (occupancyStamps) Object.assign(data, occupancyStamps)

  if (body.tableIds !== undefined) {
    const ids = Array.isArray(body.tableIds)
      ? (body.tableIds as unknown[]).filter((id): id is string => typeof id === 'string' && id.trim() !== '')
      : []
    // #318: every chosen table must belong to a layout this booking's venue may
    // use. A foreign table id would seat the booking in another venue's room, so
    // it is refused before the existing rows are touched.
    if (!(await setupItemsUsableByVenue(ids, booking.venueId))) {
      return NextResponse.json({ error: 'UNKNOWN TABLE' }, { status: 404 })
    }
    await prisma.bookingTable.deleteMany({ where: { bookingId: params.id } })
    if (ids.length > 0) {
      await prisma.bookingTable.createMany({
        data: ids.map((setupItemId) => ({ bookingId: params.id, setupItemId })),
      })
    }
  }

  const updated = await prisma.booking.update({
    where: { id: params.id },
    data,
    include: { tables: { include: { setupItem: { select: { id: true, assignedNumber: true, label: true } } } } },
  })

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'bookings.bookings.delete')
  if (denied) return denied

  const booking = await prisma.booking.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, calendarEventId: true },
  })
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, booking.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, booking.venueId, 'bookings.bookings.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.booking.update({
      where: { id: params.id },
      data: { deletedAt: now },
    })

    // The booking-generated MANUAL calendar event is a live reference to its
    // floor plan (#292). Soft-delete it with the booking so it stops blocking
    // plan deletes and stops showing as a ghost event — but only while no
    // other live record still resolves through it. An order→booking
    // conversion shares the event, so hiding it would take the kitchen's table
    // numbers away from a live order. Restore revives it; it is never
    // regenerated, so manual edits survive.
    if (!booking.calendarEventId) return
    const eventId = booking.calendarEventId
    const [otherBookings, liveOrders] = await Promise.all([
      tx.booking.count({
        where: { id: { not: booking.id }, calendarEventId: eventId, deletedAt: null },
      }),
      tx.wooOrder.count({
        where: { calendarEventId: eventId, deletedAt: null },
      }),
    ])
    if (otherBookings > 0 || liveOrders > 0) return

    // Conditional write, so an already-removed or non-MANUAL event is a no-op.
    await tx.calendarEvent.updateMany({
      where: { id: eventId, source: 'MANUAL', deletedAt: null },
      data: { deletedAt: now },
    })
  })

  return NextResponse.json({ ok: true })
}
