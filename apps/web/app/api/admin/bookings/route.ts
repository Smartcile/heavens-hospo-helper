import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolvePlacedFurniture } from '@/lib/furniture-server'
import {
  planSeatingOnTables,
  type ServicePlanTable,
} from '@/lib/service-seating'
import { seatPartyOnServicePlan, seatFailureMessage } from '@/lib/service-seating.server'
import { bookableSlotsForService } from '@/lib/service-windows'
import { guardAccess } from '@/lib/permissions'
import { areaVisibleToVenue } from '@/lib/area-scope.server'
import {
  findSetupForVenue,
  floorPlanSetupWhereForVenue,
  setupItemsUsableByVenue,
  type SetupScopeWhere,
  type VenueSetup,
} from '@/lib/floorplan-scope.server'
import { guardRoomOccupancy, type OccupancyStamps } from '@/lib/room-occupancy.server'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { resolveBookingCustomerId } from '@/lib/customer-link.server'
import { staffHasPermission } from '@/lib/permissions'

function timeToMins(t: string) { const [h, m] = t.split(':').map(Number); return h * 60 + m }

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'bookings.bookings.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const date = searchParams.get('date')
  const search = searchParams.get('search')
  const deletedOnly = searchParams.get('deleted') === '1'
  const scope = resolveVenueScopeIds(session, searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'bookings.bookings.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  // `deleted=1` lists soft-deleted bookings for the recover flow — venue-wide
  // (any date), newest deletion first.
  const where: any = deletedOnly ? { deletedAt: { not: null } } : { deletedAt: null }
  if (date) where.date = new Date(date)
  where.venueId = venueIdFilter(scope.venueIds)
  if (search) {
    where.OR = [
      { contactName: { contains: search, mode: 'insensitive' } },
      { contactPhone: { contains: search } },
      { contactEmail: { contains: search, mode: 'insensitive' } },
    ]
  }

  const bookings = await prisma.booking.findMany({
    where,
    include: {
      tables: { include: { setupItem: { select: { id: true, assignedNumber: true, label: true } } } },
      service: { select: { id: true, name: true } },
      area: { select: { id: true, name: true } },
      orders: {
        where: { deletedAt: null },
        select: {
          id: true,
          orderNumber: true,
          source: true,
          items: {
            select: { id: true, menuItemId: true, productName: true, qty: true, unitPrice: true, allergenNote: true, customerNote: true },
          },
        },
      },
    },
    orderBy: deletedOnly ? [{ date: 'desc' }, { startTime: 'asc' }] : [{ date: 'asc' }, { startTime: 'asc' }],
  })

  return NextResponse.json(bookings)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'bookings.bookings.create')
  if (denied) return denied

  const body = await req.json()
  const {
    date, startTime, endTime, partySize, contactName, contactPhone, contactEmail,
    source, notes, setupId, floorPlanSlug, tableIds, serviceId, areaId, hold,
  } = body

  if (!date || !startTime || !endTime || !partySize || !contactName) {
    return NextResponse.json({ error: 'date, startTime, endTime, partySize, and contactName are required' }, { status: 400 })
  }

  // #324/#318: MANAGER is bound to their validated active venue; ADMIN must
  // name a venue they can access (ALL VENUES is a read-only aggregate). This is
  // the same gate the rest of the wave uses.
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'bookings.bookings.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scoped.venueId

  const isHold = hold === true
  const requestedAreaId = typeof areaId === 'string' && areaId.trim() ? areaId.trim() : null
  if (requestedAreaId && !(await areaVisibleToVenue(requestedAreaId, scopedVenueId))) {
    return NextResponse.json({ error: 'UNKNOWN ROOM' }, { status: 400 })
  }

  // The ROOMS sharing graph is resolved once per request, lazily, and reused by
  // every layout lookup below (#318 review — the hot path must not fan out).
  let setupScope: SetupScopeWhere | null = null
  const getSetupScope = async (): Promise<SetupScopeWhere> => {
    if (!setupScope) setupScope = await floorPlanSetupWhereForVenue(scopedVenueId)
    return setupScope
  }

  // The chosen layout must belong to this venue or to a room explicitly shared
  // into it (#318). A foreign layout would seat the booking on another venue's
  // tables, so it is refused before anything is written.
  let chosenSetup: VenueSetup | null = null
  if (typeof setupId === 'string' && setupId.trim()) {
    chosenSetup = await findSetupForVenue(setupId.trim(), scopedVenueId, await getSetupScope())
    if (!chosenSetup) return NextResponse.json({ error: 'UNKNOWN LAYOUT' }, { status: 404 })
  }

  // Manual table selection is pinned to a layout this venue may use — and to
  // the chosen layout when one was sent — so a foreign table id can never be
  // attached to the booking.
  const manualTableIds = Array.isArray(tableIds)
    ? (tableIds as unknown[]).filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    : []
  const manualSetup: VenueSetup | null = manualTableIds.length > 0 ? chosenSetup : null
  if (manualTableIds.length > 0) {
    if (!manualSetup) return NextResponse.json({ error: 'UNKNOWN LAYOUT' }, { status: 404 })
    if (!(await setupItemsUsableByVenue(manualTableIds, scopedVenueId, manualSetup.id, await getSetupScope()))) {
      return NextResponse.json({ error: 'UNKNOWN TABLE' }, { status: 404 })
    }
  }

  // Bookings are made against a dated service — its windows define the only
  // times a booking can be placed (the modal's clickable boxes show exactly
  // these). A room HOLD (group/section space use) may stand alone without a
  // service; the internal order/event paths create via Prisma directly and are
  // unaffected.
  if (!serviceId && !isHold) return NextResponse.json({ error: 'serviceId is required' }, { status: 400 })

  const bookingStartMins = timeToMins(startTime)
  const bookingEndMins = timeToMins(endTime)

  const service = serviceId
    ? await prisma.service.findFirst({
        where: { id: serviceId, venueId: scopedVenueId, isActive: true, deletedAt: null },
        select: {
          slots: { select: { dayOfWeek: true, startTime: true, endTime: true } },
          exceptions: { select: { date: true, closed: true, startTime: true, endTime: true } },
          bookingIntervalMinutes: true,
          bookableTimes: true,
          tablePlanSetupId: true,
        },
      })
    : null
  if (serviceId) {
    if (!service) return NextResponse.json({ error: 'Service not found or inactive' }, { status: 400 })

    // The service's bookable slots are the only start times accepted — the
    // window may be the full service length (walk-ins → last calls → clock-out),
    // while bookability is the interval/times configured on the service.
    const slots = bookableSlotsForService({
      slots: service.slots,
      exceptions: service.exceptions.map((e) => ({ ...e, date: e.date.toISOString().slice(0, 10) })),
      bookingIntervalMinutes: service.bookingIntervalMinutes,
      bookableTimes: Array.isArray(service.bookableTimes) ? service.bookableTimes as string[] : null,
    }, String(date))
    const slot = slots.find((s) => s.startMins === bookingStartMins)
    if (!slot) {
      return NextResponse.json({ error: 'That time is not bookable for this service' }, { status: 409 })
    }
    if (bookingEndMins > slot.endMins) {
      return NextResponse.json({ error: 'Booking end time is outside the service window' }, { status: 409 })
    }
  }

  // #318: the service's table plan only contributes its room when this venue
  // may use it. A legacy plan from another venue behaves like NO_PLAN — it
  // must not leak its room into the booking or its calendar event.
  const servicePlan = service?.tablePlanSetupId
    ? await findSetupForVenue(service.tablePlanSetupId, scopedVenueId, await getSetupScope())
    : null

  // Fall back to the chosen layout's room when no explicit room was picked,
  // then to the service's table-plan room. Resolving it BEFORE the seating
  // branches means a blocked save never creates an orphan MANUAL calendar event.
  let resolvedAreaId = requestedAreaId
  if (!resolvedAreaId && chosenSetup) {
    resolvedAreaId = chosenSetup.areaId
  }
  if (!resolvedAreaId && servicePlan?.areaId) {
    resolvedAreaId = servicePlan.areaId
  }

  // Room occupancy (#305) — every save re-checks; a stored stamp is audit, not
  // a licence. The check runs before the table-clash/seating branches and
  // before any calendar event / booking row is written.
  let occupancyStamps: OccupancyStamps | null = null
  if (resolvedAreaId) {
    const guard = await guardRoomOccupancy({
      areaId: resolvedAreaId,
      actingVenueId: scopedVenueId,
      dateKey: String(date),
      startTime,
      endTime,
      canOverride: await staffHasPermission(session.user.id, scopedVenueId, 'bookings.bookings.override'),
      actorId: session.user.id,
      actorName: session.user.name ?? null,
      reason: body.occupancyOverrideReason,
    })
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    occupancyStamps = guard.stamps
  }

  const bookingDate = new Date(date)
  const normalizedName = String(contactName).toUpperCase().trim()
  const normalizedNotes = isHold ? 'SPACE HOLD' : (notes || null)
  // Best-effort customer link (#119): room holds are skipped inside the helper
  // and a resolver failure can never block the booking save.
  const customerId = await resolveBookingCustomerId(scopedVenueId, {
    contactName: normalizedName,
    contactPhone: contactPhone || null,
    contactEmail: contactEmail || null,
    notes: normalizedNotes,
  })
  const bookingData: any = {
    venueId: scopedVenueId,
    date: bookingDate,
    startTime, endTime,
    partySize: parseInt(String(partySize)),
    contactName: normalizedName,
    contactPhone: contactPhone || null,
    contactEmail: contactEmail || null,
    customerId,
    source: isHold ? 'PHONE' : (source || 'PHONE'),
    status: 'CONFIRMED',
    notes: normalizedNotes,
    floorPlanSlug: floorPlanSlug || null,
    areaId: resolvedAreaId,
    serviceId: serviceId || null,
    ...(occupancyStamps ?? {}),
  }

  // Manual table selection — use directly, skip auto-seat. Still guard against
  // double-booking: the tables the operator picked may already be held by an
  // overlapping booking (the UI filters, but a stale screen or a second admin
  // must not double-book a table).
  if (manualTableIds.length > 0 && manualSetup) {
    const slotStart = timeToMins(startTime)
    const slotEnd = timeToMins(endTime)

    const overlappingBookings = await prisma.booking.findMany({
      where: {
        deletedAt: null,
        venueId: scopedVenueId,
        date: bookingDate,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
      include: { tables: { select: { setupItemId: true } } },
    })

    const occupiedIds = new Set<string>()
    for (const b of overlappingBookings) {
      const bStart = timeToMins(b.startTime)
      const bEnd = timeToMins(b.endTime)
      if (bStart < slotEnd && bEnd > slotStart) {
        for (const t of b.tables) occupiedIds.add(t.setupItemId)
      }
    }

    const clash = manualTableIds.find((id) => occupiedIds.has(id))
    if (clash) {
      return NextResponse.json({ error: 'One or more selected tables are already booked for this time' }, { status: 409 })
    }

    const eventTitle = `${normalizedName} — ${partySize} PAX`
    const calEvent = await prisma.calendarEvent.create({
      data: {
        venueId: scopedVenueId,
        source: 'MANUAL',
        uid: `booking-${crypto.randomUUID()}`,
        title: eventTitle,
        startsAt: new Date(`${date}T${startTime}:00`),
        endsAt: new Date(`${date}T${endTime}:00`),
        areaId: resolvedAreaId,
        floorPlanSlug: floorPlanSlug || manualSetup.floorPlan.slug || undefined,
        floorPlanName: manualSetup.name,
      },
    })

    bookingData.calendarEventId = calEvent.id
    bookingData.seatingSetupId = manualSetup.id
    bookingData.tables = { create: manualTableIds.map((id: string) => ({ setupItemId: id })) }
  }

  // Auto-seat: use existing tables from the selected setup
  if (manualTableIds.length === 0 && chosenSetup && partySize > 0) {
    const setup = await prisma.floorPlanSetup.findFirst({
      where: { id: chosenSetup.id, ...(await getSetupScope()) },
      include: {
        items: {
          where: { deletedAt: null },
          include: { furnitureItem: true, tableProfile: true },
        },
      },
    })

    if (!setup || setup.items.length === 0) {
      return NextResponse.json({ error: 'Selected setup has no tables' }, { status: 400 })
    }

    const slotStart = timeToMins(startTime)
    const slotEnd = timeToMins(endTime)

    const overlappingBookings = await prisma.booking.findMany({
      where: {
        deletedAt: null,
        venueId: scopedVenueId,
        date: bookingDate,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
      include: { tables: { select: { setupItemId: true } } },
    })

    const bookedTableIds = new Set<string>()
    for (const b of overlappingBookings) {
      const bStart = timeToMins(b.startTime)
      const bEnd = timeToMins(b.endTime)
      if (bStart < slotEnd && bEnd > slotStart) {
        for (const t of b.tables) bookedTableIds.add(t.setupItemId)
      }
    }

    const tables: ServicePlanTable[] = setup.items.flatMap((item) => {
      const f = resolvePlacedFurniture(item)
      if (!f) return []
      return [{
        id: item.id,
        furnitureKey: f.id,
        capacity: item.tableProfile?.capacity ?? f.chairCount,
        chairCount: f.chairCount,
        width: f.width,
        depth: f.depth,
        assignedNumber: item.assignedNumber,
      }]
    })

    const plan = planSeatingOnTables(tables, bookedTableIds, parseInt(String(partySize)))
    if (!plan.ok) {
      const message = plan.reason === 'NO_FIT'
        ? `No tables can seat ${partySize} guests`
        : 'No tables available for this time slot'
      return NextResponse.json({ error: message }, { status: 409 })
    }

    const eventTitle = `${normalizedName} — ${partySize} PAX`
    const calEvent = await prisma.calendarEvent.create({
      data: {
        venueId: scopedVenueId,
        source: 'MANUAL',
        uid: `booking-${crypto.randomUUID()}`,
        title: eventTitle,
        startsAt: new Date(`${date}T${startTime}:00`),
        endsAt: new Date(`${date}T${endTime}:00`),
        areaId: resolvedAreaId,
        floorPlanSlug: floorPlanSlug || undefined,
        floorPlanName: setup.name,
      },
    })

    bookingData.calendarEventId = calEvent.id
    bookingData.seatingSetupId = setup.id
    bookingData.tables = { create: plan.itemIds.map((id) => ({ setupItemId: id })) }
  }

  // Service table plan: when the booking is for a service with a table plan
  // and no explicit setup/table choice was made, seat against the plan's
  // physical tables. A plan that cannot seat the party rejects the booking —
  // the venue configured the plan, so its capacity is the constraint.
  if (manualTableIds.length === 0 && !chosenSetup && serviceId && partySize > 0) {
    const seat = await seatPartyOnServicePlan({
      serviceId,
      venueId: scopedVenueId,
      date: bookingDate,
      startTime, endTime,
      partySize: parseInt(String(partySize)),
    })

    if (seat.ok) {
      const eventTitle = `${normalizedName} — ${partySize} PAX`
      const calEvent = await prisma.calendarEvent.create({
        data: {
          venueId: scopedVenueId,
          source: 'MANUAL',
          uid: `booking-${crypto.randomUUID()}`,
          title: eventTitle,
          startsAt: new Date(`${date}T${startTime}:00`),
          endsAt: new Date(`${date}T${endTime}:00`),
          areaId: resolvedAreaId,
          floorPlanSlug: seat.floorPlanSlug || undefined,
          floorPlanName: seat.setupName,
        },
      })

      bookingData.calendarEventId = calEvent.id
      bookingData.seatingSetupId = seat.setupId
      bookingData.tables = { create: seat.itemIds.map((id) => ({ setupItemId: id })) }
    } else if (seat.reason !== 'NO_PLAN') {
      return NextResponse.json({ error: seatFailureMessage(seat.reason, parseInt(String(partySize))) }, { status: 409 })
    }
  }

  // Any seating path that resolved a layout also resolves its room, so the
  // booking and its calendar event land in the same room's occupancy list.
  if (!bookingData.areaId && bookingData.seatingSetupId) {
    const seatSetup = await prisma.floorPlanSetup.findFirst({
      where: { id: bookingData.seatingSetupId, deletedAt: null },
      select: { areaId: true },
    })
    if (seatSetup?.areaId) {
      bookingData.areaId = seatSetup.areaId
      if (bookingData.calendarEventId) {
        await prisma.calendarEvent.update({
          where: { id: bookingData.calendarEventId },
          data: { areaId: seatSetup.areaId },
        })
      }
    }
  }

  const booking = await prisma.booking.create({
    data: bookingData,
    include: { tables: true },
  })

  return NextResponse.json(booking, { status: 201 })
}
