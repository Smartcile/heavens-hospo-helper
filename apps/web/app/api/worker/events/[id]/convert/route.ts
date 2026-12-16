import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerMayManageEvents } from '@/lib/worker-event-access'
import { BEO_STATUS_VALUES, convertEnquiry } from '@/lib/enquiries.server'
import { findSetupForVenue } from '@/lib/floorplan-scope.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy } from '@/lib/room-occupancy.server'

type Params = { params: { id: string } }

/** POST /api/worker/events/[id]/convert — turn the worker venue's enquiry into a BEO. */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.events.manage')
  if (guardDenied) return guardDenied
  if (!(await workerMayManageEvents(session))) {
    return NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const requested = String(body.status ?? 'TENTATIVE').toUpperCase()
  const status = (BEO_STATUS_VALUES as readonly string[]).includes(requested)
    ? (requested as (typeof BEO_STATUS_VALUES)[number])
    : 'TENTATIVE'

  const enquiry = await prisma.event.findFirst({
    where: { id: params.id, status: 'ENQUIRY', venueId: session!.venueId, deletedAt: null },
    select: {
      id: true,
      areaId: true,
      setupId: true,
      eventDate: true,
      startTime: true,
      endTime: true,
    },
  })
  if (!enquiry) {
    return NextResponse.json({ error: 'Not an enquiry in this venue' }, { status: 404 })
  }

  // Occupancy (#305) — workers never override.
  if (isEventOccupying(status)) {
    // #318: the chosen layout only contributes its room when this venue may use
    // it — a foreign layout must not leak or occupy a room.
    let setupAreaId: string | null = null
    if (!enquiry.areaId && enquiry.setupId) {
      setupAreaId = (await findSetupForVenue(enquiry.setupId, session!.venueId))?.areaId ?? null
    }
    const areaId = enquiry.areaId ?? setupAreaId ?? null
    if (areaId) {
      const guard = await guardRoomOccupancy({
        areaId,
        actingVenueId: session!.venueId,
        dateKey: enquiry.eventDate.toISOString().slice(0, 10),
        startTime: enquiry.startTime,
        endTime: enquiry.endTime,
        exclude: { eventIds: [enquiry.id] },
        role: session!.role,
        allowOverride: false,
      })
      if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status })
    }
  }

  const event = await convertEnquiry(params.id, session!.venueId, status)
  if (!event) {
    return NextResponse.json({ error: 'Not an enquiry in this venue' }, { status: 404 })
  }
  return NextResponse.json(event)
}
