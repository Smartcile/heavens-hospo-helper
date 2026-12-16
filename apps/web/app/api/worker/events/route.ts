import { NextRequest, NextResponse } from 'next/server'
import { prisma, Prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerMayManageEvents } from '@/lib/worker-event-access'
import { buildEventData, eventInclude } from '@/lib/events.server'
import { areaVisibleToVenue } from '@/lib/area-scope.server'
import { findSetupForVenue, type VenueSetup } from '@/lib/floorplan-scope.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy } from '@/lib/room-occupancy.server'
import { resolveEventCustomerId } from '@/lib/customer-link.server'

// ── Worker event management ──────────────────────────────────────────────
// Managers / granted floor staff can create and edit BEOs from the phone. The
// venue is ALWAYS the worker's own — no client-supplied venue is trusted.

/** GET /api/worker/events — this venue's events, newest first. */
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.events.manage')
  if (guardDenied) return guardDenied
  if (!(await workerMayManageEvents(session))) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const events = await prisma.event.findMany({
    where: { venueId: session!.venueId, deletedAt: null },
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
    take: 200,
  })

  return NextResponse.json(events)
}

/** POST /api/worker/events — create an event for the worker's venue. */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.events.manage')
  if (guardDenied) return guardDenied
  if (!(await workerMayManageEvents(session))) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const { data, error } = buildEventData(body)
  if (error) return NextResponse.json({ error }, { status: 400 })
  if (!data.name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  if (!data.eventDate) return NextResponse.json({ error: 'Event date is required' }, { status: 400 })

  if (typeof data.areaId === 'string' && data.areaId) {
    if (!(await areaVisibleToVenue(data.areaId, session!.venueId))) {
      return NextResponse.json({ error: 'UNKNOWN ROOM' }, { status: 400 })
    }
  }

  // #318: the chosen layout must belong to the worker venue or to a room
  // explicitly shared into it.
  let chosenSetup: VenueSetup | null = null
  if (typeof data.setupId === 'string' && data.setupId) {
    chosenSetup = await findSetupForVenue(data.setupId, session!.venueId)
    if (!chosenSetup) return NextResponse.json({ error: 'UNKNOWN LAYOUT' }, { status: 404 })
  }

  // Occupancy (#305) — workers never override (allowOverride false).
  let resolvedAreaId = typeof data.areaId === 'string' ? data.areaId : null
  if (!resolvedAreaId && chosenSetup) {
    resolvedAreaId = chosenSetup.areaId
  }
  if (resolvedAreaId && typeof data.status === 'string' && isEventOccupying(data.status)) {
    const guard = await guardRoomOccupancy({
      areaId: resolvedAreaId,
      actingVenueId: session!.venueId,
      dateKey: (data.eventDate as Date).toISOString().slice(0, 10),
      startTime: data.startTime == null ? null : String(data.startTime),
      endTime: data.endTime == null ? null : String(data.endTime),
      role: session!.role,
      allowOverride: false,
    })
    if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
  }

  // Customer link (#119): an explicit id must belong to this venue and skips
  // resolution; otherwise resolve best-effort from the event's contact fields.
  if (body.customerId !== undefined) {
    if (typeof data.customerId === 'string' && data.customerId) {
      const customer = await prisma.customer.findFirst({
        where: { id: data.customerId, venueId: session!.venueId, deletedAt: null },
        select: { id: true },
      })
      if (!customer) return NextResponse.json({ error: 'UNKNOWN CUSTOMER' }, { status: 404 })
    }
  } else {
    const customerId = await resolveEventCustomerId(session!.venueId, {
      contactName: typeof data.contactName === 'string' ? data.contactName : null,
      contactEmail: typeof data.contactEmail === 'string' ? data.contactEmail : null,
      contactPhone: typeof data.contactPhone === 'string' ? data.contactPhone : null,
    })
    data.customerId = customerId
  }

  const event = await prisma.event.create({
    data: {
      ...(data as Prisma.EventUncheckedCreateInput),
      venueId: session!.venueId,
      history: [
        { at: new Date().toISOString(), type: 'CREATED', note: 'EVENT CREATED ON THE WORKER APP' },
      ] as Prisma.InputJsonValue,
    },
    include: eventInclude,
  })

  return NextResponse.json(event, { status: 201 })
}
