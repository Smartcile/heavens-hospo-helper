import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { venueFromApiKey } from '@/lib/public-api'
import { availabilityForDate } from '@/lib/service-availability'
import { seatPartyOnServicePlan, seatFailureMessage } from '@/lib/service-seating.server'
import { guardRoomOccupancy } from '@/lib/room-occupancy.server'
import { resolveBookingCustomerId } from '@/lib/customer-link.server'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * Booking-only reservations (no payment, no products): validates the slot
 * has enough remaining covers, then creates a Booking on the venue's default
 * setup. When the service has a table plan, the party is seated on the plan's
 * physical tables (and rejected if the plan cannot seat them); otherwise the
 * venue seats manually.
 */
export async function POST(req: NextRequest) {
  const venue = await venueFromApiKey(req)
  if (!venue) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { serviceId, date, time, partySize, name, phone, email, notes } = body as {
    serviceId?: string
    date?: string
    time?: string
    partySize?: number
    name?: string
    phone?: string
    email?: string
    notes?: string
  }

  if (!serviceId || typeof serviceId !== 'string') {
    return NextResponse.json({ error: 'serviceId is required' }, { status: 400 })
  }
  if (!date || !DATE_RE.test(date)) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
  }
  if (!time || !TIME_RE.test(time)) {
    return NextResponse.json({ error: 'time must be HH:mm (the slot start)' }, { status: 400 })
  }
  const party = Math.floor(Number(partySize))
  if (!Number.isFinite(party) || party < 1 || party > 500) {
    return NextResponse.json({ error: 'partySize must be 1-500' }, { status: 400 })
  }
  if (!name?.trim()) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 })
  }

  const service = await prisma.service.findFirst({
    where: { id: serviceId, venueId: venue.id, isActive: true, deletedAt: null },
    include: { slots: true, exceptions: true },
  })
  if (!service) return NextResponse.json({ error: 'Service not found' }, { status: 404 })

  const rows = await availabilityForDate(venue.id, date, party)
  const row = rows.find((r) => r.service.id === service.id)
  if (!row || row.resolved.closed) {
    return NextResponse.json({ error: 'Service not running on this date' }, { status: 422 })
  }
  const slot = row.resolved.slots.find((s) => s.startTime === time)
  if (!slot) {
    return NextResponse.json({ error: 'Slot not found for this date' }, { status: 422 })
  }
  const totals = row.totals.find((t) => t.startTime === time)
  if (!totals?.available) {
    return NextResponse.json({ error: 'Slot full — not enough covers left' }, { status: 422 })
  }

  // Best-effort customer link (#119) — a resolver failure must never block the
  // public booking. Public notes are never treated as a SPACE HOLD marker.
  const customerId = await resolveBookingCustomerId(venue.id, {
    contactName: name.trim(),
    contactPhone: phone?.trim() || null,
    contactEmail: email?.trim() || null,
    notes: null,
  })

  const bookingData: any = {
    venueId: venue.id,
    date: new Date(date + 'T00:00:00.000Z'),
    startTime: time,
    endTime: slot.endTime,
    partySize: party,
    contactName: name.trim(),
    contactPhone: phone?.trim() || null,
    contactEmail: email?.trim() || null,
    customerId,
    notes: notes?.trim() || null,
    source: 'ONLINE',
    status: 'CONFIRMED',
    serviceId: service.id,
  }

  // Service table plan — seat against the plan's physical tables. A plan that
  // cannot seat the party rejects the booking: the venue configured the plan,
  // so its capacity is a real constraint, not a silent squeeze.
  const seat = await seatPartyOnServicePlan({
    serviceId: service.id,
    venueId: venue.id,
    date: bookingData.date,
    startTime: time,
    endTime: slot.endTime,
    partySize: party,
  })

  if (seat.ok) {
    // The seated layout names the room this booking occupies. Resolve it and
    // run the save-time occupancy guard BEFORE any write, so the public widget
    // (API key) can never double-book an occupied room. Public callers cannot
    // override; a busy room is a plain 409 they can show as "fully booked".
    const seatSetup = await prisma.floorPlanSetup.findFirst({
      where: { id: seat.setupId, deletedAt: null },
      select: { areaId: true },
    })
    const areaId = seatSetup?.areaId ?? null
    if (areaId) {
      const guard = await guardRoomOccupancy({
        areaId,
        actingVenueId: venue.id,
        dateKey: date,
        startTime: time,
        endTime: slot.endTime,
        role: 'PUBLIC',
        allowOverride: false,
      })
      if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    }

    const calEvent = await prisma.calendarEvent.create({
      data: {
        venueId: venue.id,
        source: 'MANUAL',
        uid: `booking-${crypto.randomUUID()}`,
        title: `${name.trim().toUpperCase()} — ${party} PAX`,
        startsAt: new Date(`${date}T${time}:00`),
        endsAt: new Date(`${date}T${slot.endTime}:00`),
        areaId,
        floorPlanSlug: seat.floorPlanSlug || undefined,
        floorPlanName: seat.setupName,
      },
    })
    bookingData.calendarEventId = calEvent.id
    bookingData.seatingSetupId = seat.setupId
    bookingData.areaId = areaId
    bookingData.tables = { create: seat.itemIds.map((id) => ({ setupItemId: id })) }
  } else if (seat.reason !== 'NO_PLAN') {
    return NextResponse.json({ error: seatFailureMessage(seat.reason, party) }, { status: 422 })
  }

  const booking = await prisma.booking.create({
    data: bookingData,
    include: { tables: true },
  })

  return NextResponse.json(
    {
      booking: {
        id: booking.id,
        date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        partySize: booking.partySize,
        status: booking.status,
      },
      remaining: totals.remaining - party,
    },
    { status: 201 },
  )
}
