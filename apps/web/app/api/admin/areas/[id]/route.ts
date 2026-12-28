import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  applyAreaCombinationSet,
  areaCombinationInclude,
  detachAreaCombinationLinks,
  mapAreaCombinationLinks,
  resolveCombinationComponents,
} from '@/lib/area-combinations.server'
import { canShareFromVenue, recordVenueShareEvent } from '@/lib/venue-sharing.server'

type SessionLike = {
  user: { venueId: string; availableVenueIds: string[] }
}

function managerCanUse(session: SessionLike, venueId: string): boolean {
  return getAccessibleVenueIds(session).includes(venueId)
}

async function loadArea(session: SessionLike, req: NextRequest, id: string) {
  const area = await prisma.area.findFirst({ where: { id, deletedAt: null } })
  if (!area) return { error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  if (!managerCanUse(session, area.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { area }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.view')
  if (denied) return denied

  const loaded = await loadArea(session, req, params.id)
  if ('error' in loaded) return loaded.error
  if (!(await staffHasPermission(session.user.id, loaded.area.venueId, 'team.roster.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const area = await prisma.area.findUnique({
    where: { id: params.id },
    include: {
      floorPlan: { select: { id: true, slug: true, name: true } },
      ...areaCombinationInclude,
      feeds: {
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, url: true, source: true, isActive: true, lastSyncedAt: true },
      },
    },
  })
  if (!area) return NextResponse.json({ area: null })
  const { components, partOfCombinations, ...rest } = area
  return NextResponse.json({
    area: { ...rest, ...mapAreaCombinationLinks({ components, partOfCombinations }) },
  })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.edit')
  if (denied) return denied

  const loaded = await loadArea(session, req, params.id)
  if ('error' in loaded) return loaded.error
  const { area } = loaded
  if (!(await staffHasPermission(session.user.id, area.venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as {
    name?: string
    colour?: string | null
    floorPlanId?: string | null
    capacity?: number | string | null
    isActive?: boolean
    notes?: string | null
    sharedVenueIds?: unknown
    componentAreaIds?: unknown
  } | null
  if (!body) return NextResponse.json({ error: 'INVALID BODY' }, { status: 400 })

  const data: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = body.name.trim().toUpperCase()
    if (!name) return NextResponse.json({ error: 'AREA NAME IS REQUIRED' }, { status: 400 })
    data.name = name
  }

  if (body.capacity !== undefined) {
    const blank = body.capacity === null || String(body.capacity).trim() === ''
    const capacity = blank ? null : Number(body.capacity)
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) {
      return NextResponse.json({ error: 'CAPACITY MUST BE A WHOLE NUMBER' }, { status: 400 })
    }
    data.capacity = capacity
  }

  if (body.colour !== undefined) data.colour = body.colour?.trim() || null
  if (body.notes !== undefined) data.notes = body.notes?.trim() || null
  if (body.isActive !== undefined) data.isActive = !!body.isActive

  if (body.floorPlanId !== undefined) {
    if (body.floorPlanId) {
      const plan = await prisma.floorPlan.findFirst({
        where: { id: body.floorPlanId, venueId: area.venueId, deletedAt: null },
        select: { id: true },
      })
      if (!plan) return NextResponse.json({ error: 'UNKNOWN FLOOR PLAN' }, { status: 400 })
      data.floorPlanId = body.floorPlanId
    } else {
      data.floorPlanId = null
    }
  }

  // Combined rooms (#304). `componentAreaIds` is replace-set semantics:
  // omitted (or null) = untouched, `[]` = clear, an array = replace. A room
  // that is already a component cannot gain components (one level only).
  let componentAreaIds: string[] | null = null
  if (body.componentAreaIds !== undefined && body.componentAreaIds !== null) {
    const resolved = await resolveCombinationComponents({
      venueId: area.venueId,
      value: body.componentAreaIds,
      selfId: area.id,
    })
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 422 })
    componentAreaIds = resolved.ids
  }

  // Shared-room targets — validated BEFORE the transaction (#321/#322/#456): the
  // owner must share ROOMS, and every target must exist and be live. The target
  // does NOT have to be in the actor's accessible venues (#350 acting-venue
  // rule): a manager at the owning venue may share/unshare a room with any live
  // venue. A bad list writes nothing.
  let nextSharedIds: string[] | null = null
  if (body.sharedVenueIds !== undefined) {
    const raw = Array.isArray(body.sharedVenueIds) ? body.sharedVenueIds : []
    const requested = [
      ...new Set(
        raw
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter((id) => id && id !== area.venueId),
      ),
    ]
    if (requested.length > 0) {
      const shareCheck = await canShareFromVenue(area.venueId, 'ROOMS')
      if (!shareCheck.ok) {
        return NextResponse.json({ error: shareCheck.error }, { status: shareCheck.status })
      }
      const targets = await prisma.venue.findMany({
        where: { id: { in: requested }, deletedAt: null, isActive: true },
        select: { id: true },
      })
      if (targets.length !== requested.length) {
        return NextResponse.json({ error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' }, { status: 422 })
      }
    }
    nextSharedIds = requested
  }

  let previousSharedIds: string[] = []
  if (nextSharedIds !== null) {
    const prev = await prisma.areaVenue.findMany({
      where: { areaId: area.id, isOwner: false, deletedAt: null },
      select: { venueId: true },
    })
    previousSharedIds = prev.map((row) => row.venueId)
  }

  const updated = await prisma.$transaction(async (tx) => {
    const areaRow = await tx.area.update({ where: { id: area.id }, data })

    if (nextSharedIds !== null) {
      const current = await tx.areaVenue.findMany({
        where: { areaId: area.id, deletedAt: null },
        select: { venueId: true, isOwner: true },
      })
      const currentShared = new Set(current.filter((r) => !r.isOwner).map((r) => r.venueId))
      const next = new Set(nextSharedIds)
      // Owner row always stays.
      await tx.areaVenue.upsert({
        where: { areaId_venueId: { areaId: area.id, venueId: area.venueId } },
        update: { isOwner: true, deletedAt: null, isActive: true },
        create: { areaId: area.id, venueId: area.venueId, isOwner: true },
      })
      for (const venueId of next) {
        await tx.areaVenue.upsert({
          where: { areaId_venueId: { areaId: area.id, venueId } },
          update: { isOwner: false, deletedAt: null, isActive: true },
          create: { areaId: area.id, venueId, isOwner: false },
        })
      }
      const removed = [...currentShared].filter((id) => !next.has(id))
      if (removed.length > 0) {
        await tx.areaVenue.updateMany({
          where: { areaId: area.id, venueId: { in: removed } },
          data: { deletedAt: new Date(), isActive: false },
        })
      }
    }

    if (componentAreaIds !== null) {
      await applyAreaCombinationSet(tx, area.id, componentAreaIds)
    }

    return areaRow
  })

  // Audit grants/revokes after the write (best-effort, never blocks the save).
  if (nextSharedIds !== null) {
    const previous = new Set(previousSharedIds)
    const next = new Set(nextSharedIds)
    for (const venueId of nextSharedIds) {
      if (!previous.has(venueId)) {
        await recordVenueShareEvent({
          sourceVenueId: area.venueId,
          targetVenueId: venueId,
          scope: 'ROOMS',
          action: 'GRANT',
          itemCount: 1,
          session,
        })
      }
    }
    for (const venueId of previousSharedIds) {
      if (!next.has(venueId)) {
        await recordVenueShareEvent({
          sourceVenueId: area.venueId,
          targetVenueId: venueId,
          scope: 'ROOMS',
          action: 'REVOKE',
          itemCount: 1,
          session,
        })
      }
    }
  }

  return NextResponse.json({ area: updated })
}

// Removing an area keeps its calendars alive: they stay as standalone
// (unassigned) feeds and keep syncing, and its events fall back to LOCATION /
// floor-plan matching on the roster. `roomDismissed` stops the boot migration
// from re-creating the room from those feeds — deleting a room sticks.
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.roster.edit')
  if (denied) return denied

  const loaded = await loadArea(session, req, params.id)
  if ('error' in loaded) return loaded.error
  const { area } = loaded
  if (!(await staffHasPermission(session.user.id, area.venueId, 'team.roster.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const sharedVenueIds = (
    await prisma.areaVenue.findMany({
      where: { areaId: area.id, isOwner: false, deletedAt: null },
      select: { venueId: true },
    })
  ).map((link) => link.venueId)

  const detached = await prisma.$transaction(async (tx) => {
    const result = await detachAreaCombinationLinks(tx, area.id)
    await tx.areaVenue.updateMany({
      where: { areaId: area.id, deletedAt: null },
      data: { deletedAt: new Date() },
    })
    await tx.calendarFeed.updateMany({
      where: { areaId: area.id, deletedAt: null },
      data: { areaId: null, roomDismissed: true },
    })
    await tx.calendarEvent.updateMany({
      where: { areaId: area.id, deletedAt: null },
      data: { areaId: null },
    })
    await tx.area.update({
      where: { id: area.id },
      data: { deletedAt: new Date(), isActive: false },
    })
    return result
  })

  for (const targetVenueId of sharedVenueIds) {
    await recordVenueShareEvent({
      sourceVenueId: area.venueId,
      targetVenueId,
      scope: 'ROOMS',
      action: 'REVOKE',
      itemCount: 1,
      reason: 'ROOM DELETED',
      session,
    })
  }

  return NextResponse.json({ success: true, ...detached })
}
