import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { getManagerVenueId, getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  applyAreaCombinationSet,
  areaCombinationInclude,
  detachAreaCombinationLinks,
  mapAreaCombinationLinks,
  resolveCombinationComponents,
} from '@/lib/area-combinations.server'

type SessionLike = {
  user: { role: string; venueId: string; availableVenueIds: string[] }
}

function managerCanUse(session: SessionLike, venueId: string): boolean {
  return session.user.role === 'ADMIN' || getAccessibleVenueIds(session).includes(venueId)
}

async function loadArea(session: SessionLike, req: NextRequest, id: string) {
  const area = await prisma.area.findFirst({ where: { id, deletedAt: null } })
  if (!area) return { error: NextResponse.json({ error: 'NOT FOUND' }, { status: 404 }) }
  const managerVenue = getManagerVenueId(session, req)
  if (managerVenue && area.venueId !== managerVenue) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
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

  const updated = await prisma.$transaction(async (tx) => {
    const areaRow = await tx.area.update({ where: { id: area.id }, data })

    if (body.sharedVenueIds !== undefined) {
      // Sharing is an owner-only write: `loadArea` already blocks a manager
      // whose active venue is not the owner. An ADMIN may manage any venue,
      // but only share with venues they can access.
      const accessible = getAccessibleVenueIds(session)
      const nextIds = (Array.isArray(body.sharedVenueIds) ? body.sharedVenueIds : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id && id !== area.venueId && accessible.includes(id))
      const current = await tx.areaVenue.findMany({
        where: { areaId: area.id, deletedAt: null },
        select: { venueId: true, isOwner: true },
      })
      const currentShared = new Set(current.filter((r) => !r.isOwner).map((r) => r.venueId))
      const next = new Set(nextIds)
      // Owner row always stays.
      await tx.areaVenue.upsert({
        where: { areaId_venueId: { areaId: area.id, venueId: area.venueId } },
        update: { isOwner: true, deletedAt: null },
        create: { areaId: area.id, venueId: area.venueId, isOwner: true },
      })
      for (const venueId of next) {
        await tx.areaVenue.upsert({
          where: { areaId_venueId: { areaId: area.id, venueId } },
          update: { isOwner: false, deletedAt: null },
          create: { areaId: area.id, venueId, isOwner: false },
        })
      }
      const removed = [...currentShared].filter((id) => !next.has(id))
      if (removed.length > 0) {
        await tx.areaVenue.updateMany({
          where: { areaId: area.id, venueId: { in: removed } },
          data: { deletedAt: new Date() },
        })
      }
    }

    if (componentAreaIds !== null) {
      await applyAreaCombinationSet(tx, area.id, componentAreaIds)
    }

    return areaRow
  })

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

  return NextResponse.json({ success: true, ...detached })
}
