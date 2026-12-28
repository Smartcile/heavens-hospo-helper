import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { normaliseRoomSetupInput } from '@/lib/room-setup'
import { getAccessibleVenueIds, resolveScopedVenueId, isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'
import { FLOORPLAN_IN_USE_ERROR } from '@/lib/floorplan-usage'
import { findFloorPlanSetupBlockers } from '@/lib/floorplan-usage.server'

interface Params { params: { id: string; setupId: string } }

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'floorplans.plans.view')
  if (denied) return denied

  // #318: a layout is readable only through a plan this session can access. A
  // shared room exposes its name/slug via the setup picker, never the owner's
  // layout geometry (#321), so this raw read stays owner-only.
  const plan = await prisma.floorPlan.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { venueId: true },
  })
  if (!plan) return NextResponse.json({ error: 'Floor plan not found' }, { status: 404 })
  if (!getAccessibleVenueIds(session).includes(plan.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, plan.venueId, 'floorplans.plans.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const setup = await prisma.floorPlanSetup.findFirst({
    // Plan-scoped: a setup id from another plan 404s instead of being read.
    where: { id: params.setupId, floorPlanId: params.id, deletedAt: null },
    include: {
      items: {
        where: { deletedAt: null, isActive: true },
        include: {
          furnitureItem: {
            select: {
              id: true, name: true, elementWidth: true, elementDepth: true,
              elementShape: true, elementVertices: true, defaultColour: true,
              defaultChairCount: true, seatingDensity: true, maxHeadChairs: true,
              chairItemId: true,
            },
          },
          // Still selected so a layout saved before the furniture migration
          // keeps rendering instead of collapsing to zero-size tables.
          tableProfile: { select: { id: true, name: true, width: true, depth: true, colour: true, chairCount: true } },
        },
        orderBy: { sortOrder: 'asc' },
      },
      groups: {
        where: { deletedAt: null },
        include: { _count: { select: { items: true } } },
      },
    },
  })
  if (!setup) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json(setup)
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'floorplans.plans.edit')
  if (denied) return denied

  const setup = await prisma.floorPlanSetup.findFirst({
    // Plan-scoped like GET/DELETE: a setup id from another plan 404s instead of
    // being written, so the venue gate below can never be routed around.
    where: { id: params.setupId, floorPlanId: params.id, deletedAt: null },
    include: { floorPlan: { select: { venueId: true } } },
  })
  if (!setup) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, setup.floorPlan.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, setup.floorPlan.venueId, 'floorplans.plans.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  // #353: the owner's dressed-room photos are only writable by the venue that
  // owns the plan. An ADMIN acting for another venue may still link the room and
  // update its label, but never change (or clear) the owner's photos. The acting
  // venue comes from the explicit payload, the query, or the active-venue cookie.
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body?.venueId === 'string' ? body.venueId : undefined,
  )
  // A MANAGER only reaches this point when their HOME venue owns the plan (the
  // 403 above refuses anything else), so the active-venue cookie must never turn
  // their own photo edit into a silent no-op.
  const ownsPlan =
    isVenueLocked(session) ||
    (!('error' in scoped) && scoped.venueId === setup.floorPlan.venueId)

  const data: Record<string, unknown> = {}
  if (body.name !== undefined) data.name = String(body.name).toUpperCase().trim()
  if (body.eventDate !== undefined) data.eventDate = body.eventDate ? new Date(body.eventDate) : null
  if (body.calendarEventId !== undefined) data.calendarEventId = body.calendarEventId
  if (body.areaId !== undefined) {
    if (body.areaId) {
      const area = await prisma.area.findFirst({
        where: { id: String(body.areaId), venueId: setup.floorPlan.venueId, deletedAt: null },
        select: { id: true },
      })
      data.areaId = area ? area.id : null
    } else {
      data.areaId = null
    }
  }
  if (body.notes !== undefined) {
    data.notes = typeof body.notes === 'string' ? body.notes.trim() || null : body.notes
  }
  if (
    body.roomName !== undefined ||
    body.guestCapacity !== undefined ||
    body.setupStyle !== undefined ||
    body.imageUrls !== undefined
  ) {
    // Only presentation fields — geometry is saved through the setup-items route.
    const room = normaliseRoomSetupInput(body)
    if (body.roomName !== undefined) data.roomName = room.roomName
    if (body.guestCapacity !== undefined) data.guestCapacity = room.guestCapacity
    if (body.setupStyle !== undefined) data.setupStyle = room.setupStyle
    // Elsewhere in the payload the photo list is dropped before the write, so a
    // foreign save can never wipe the owner's photos.
    if (body.imageUrls !== undefined && ownsPlan) data.imageUrls = room.imageUrls
  }

  // A foreign save still returns the row, but never the owner's photos.
  const respond = <T extends object>(row: T) =>
    NextResponse.json(ownsPlan ? row : { ...row, imageUrls: [] })

  // Promoting a layout to default demotes the incumbent in the same
  // transaction — two defaults would make "what does the room revert to?"
  // ambiguous, and table numbering hangs off the answer.
  if (body.isDefault === true && !setup.isDefault) {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.floorPlanSetup.updateMany({
        where: { floorPlanId: setup.floorPlanId, isDefault: true, deletedAt: null },
        data: { isDefault: false },
      })
      return tx.floorPlanSetup.update({
        where: { id: params.setupId },
        data: { ...data, isDefault: true },
      })
    })
    return respond(updated)
  }

  const updated = await prisma.floorPlanSetup.update({
    where: { id: params.setupId },
    data,
  })
  return respond(updated)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'floorplans.plans.edit')
  if (denied) return denied

  const setup = await prisma.floorPlanSetup.findFirst({
    // Plan-scoped: a setup id from another plan 404s instead of being deleted.
    where: { id: params.setupId, floorPlanId: params.id, deletedAt: null },
    include: { floorPlan: { select: { venueId: true } } },
  })
  if (!setup) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // Same accessible-venue check as the plan DELETE/PUT.
  if (!getAccessibleVenueIds(session).includes(setup.floorPlan.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, setup.floorPlan.venueId, 'floorplans.plans.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // The default layout is the arrangement the venue reverts to between events,
  // and it owns the real table numbers. It can be edited, never removed.
  if (setup.isDefault) {
    return NextResponse.json(
      { error: 'THE DEFAULT LAYOUT CANNOT BE DELETED — EDIT IT INSTEAD' },
      { status: 409 },
    )
  }

  // A layout that events, services, bookings or templates still resolve through
  // cannot be deleted — it would silently strand them (#122).
  const blockers = await findFloorPlanSetupBlockers(params.setupId)
  if (blockers.length > 0) {
    return NextResponse.json({ error: FLOORPLAN_IN_USE_ERROR, blockers }, { status: 409 })
  }

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.setupItem.updateMany({
      where: { setupId: params.setupId, deletedAt: null },
      data: { deletedAt: now, isActive: false },
    })
    await tx.tableGroup.updateMany({
      where: { setupId: params.setupId, deletedAt: null },
      data: { deletedAt: now },
    })
    await tx.floorPlanSetup.update({
      where: { id: params.setupId },
      data: { deletedAt: now, isActive: false },
    })
  })

  return NextResponse.json({ success: true })
}
