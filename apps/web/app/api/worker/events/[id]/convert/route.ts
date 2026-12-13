import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { workerMayManageEvents } from '@/lib/worker-event-access'
import { BEO_STATUS_VALUES, convertEnquiry } from '@/lib/enquiries.server'
import { isEventOccupying } from '@/lib/room-occupancy'
import { guardRoomOccupancy } from '@/lib/room-occupancy.server'

type Params = { params: { id: string } }

/** POST /api/worker/events/[id]/convert — turn the worker venue's enquiry into a BEO. */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getWorkerSession()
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
      setup: { select: { areaId: true } },
    },
  })
  if (!enquiry) {
    return NextResponse.json({ error: 'Not an enquiry in this venue' }, { status: 404 })
  }

  // Occupancy (#305) — workers never override.
  if (isEventOccupying(status)) {
    const areaId = enquiry.areaId ?? enquiry.setup?.areaId ?? null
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
