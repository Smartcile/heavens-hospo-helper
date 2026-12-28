import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { ensureDefaultSetup } from '@/lib/furniture-server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, sessionCanAccessVenue } from '@/lib/venue-scope'
import { normaliseRoomSetupInput } from '@/lib/room-setup'

interface Params { params: { id: string } }

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'floorplans.plans.view')
  if (denied) return denied

  const plan = await prisma.floorPlan.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!plan) return NextResponse.json({ error: 'Floor plan not found' }, { status: 404 })

  // #318: layouts of a plan this session cannot access are refused — before the
  // default-layout creation below, which would otherwise write into a foreign
  // venue's plan.
  if (!getAccessibleVenueIds(session).includes(plan.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, plan.venueId, 'floorplans.plans.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Every plan always has a default layout to fall back to, so create it on
  // first read rather than making the editor cope with "no layouts at all".
  await ensureDefaultSetup(params.id)

  const setups = await prisma.floorPlanSetup.findMany({
    where: { floorPlanId: params.id, deletedAt: null },
    include: {
      _count: { select: { items: true } },
    },
    // Default first, then event layouts newest-first.
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
  })

  return NextResponse.json(setups)
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'floorplans.plans.edit')
  if (denied) return denied

  const plan = await prisma.floorPlan.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!plan) return NextResponse.json({ error: 'Floor plan not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, plan.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, plan.venueId, 'floorplans.plans.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  if (!body.name?.trim()) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 })
  }

  const room = normaliseRoomSetupInput(body)
  const setup = await prisma.floorPlanSetup.create({
    data: {
      floorPlanId: params.id,
      name: body.name.toUpperCase().trim(),
      eventDate: body.eventDate ? new Date(body.eventDate) : null,
      calendarEventId: body.calendarEventId ?? null,
      notes: body.notes ?? null,
      roomName: room.roomName,
      guestCapacity: room.guestCapacity,
      setupStyle: room.setupStyle,
      imageUrls: room.imageUrls,
    },
  })

  return NextResponse.json(setup, { status: 201 })
}
