import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { findAccessiblePlanSetup } from '@/lib/floorplan-scope.server'

interface Params { params: { id: string; setupId: string } }

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'floorplans.plans.view')
  if (denied) return denied

  // #318: group rows carry placement geometry, so they are owner/admin-only —
  // a room shared into another venue exposes only its summary (#321).
  const lookup = await findAccessiblePlanSetup(params.id, params.setupId, getAccessibleVenueIds(session))
  if ('status' in lookup) {
    return NextResponse.json({ error: lookup.error }, { status: lookup.status })
  }
  if (
    !(await staffHasPermission(session.user.id, lookup.setup.venueId, 'floorplans.plans.view'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const groups = await prisma.tableGroup.findMany({
    where: { setupId: params.setupId, deletedAt: null },
    include: { _count: { select: { items: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return NextResponse.json(groups)
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'floorplans.plans.edit')
  if (denied) return denied

  // Same scope for writes: the validated accessible venue replaces the old
  // home-venue ternary, so an assigned-venue manager keeps working and a
  // foreign setup is refused.
  const lookup = await findAccessiblePlanSetup(params.id, params.setupId, getAccessibleVenueIds(session))
  if ('status' in lookup) {
    return NextResponse.json({ error: lookup.error }, { status: lookup.status })
  }
  if (
    !(await staffHasPermission(session.user.id, lookup.setup.venueId, 'floorplans.plans.edit'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { name, itemIds } = body

  if (!Array.isArray(itemIds) || itemIds.length < 2) {
    return NextResponse.json({ error: 'At least 2 itemIds are required to form a group' }, { status: 400 })
  }

  // Validate all items are the same furniture. `tableProfileId` is deprecated
  // and null on migrated/new placements, so resolve the same furniture key the
  // planner uses (`furnitureItemId ?? tableProfileId`) and reject gaps.
  const items = await prisma.setupItem.findMany({
    where: { id: { in: itemIds }, setupId: params.setupId, deletedAt: null },
    select: { id: true, furnitureItemId: true, tableProfileId: true },
  })
  if (items.length !== itemIds.length) {
    return NextResponse.json({ error: 'One or more itemIds are invalid' }, { status: 400 })
  }
  const keys = items.map((i) => i.furnitureItemId ?? i.tableProfileId ?? null)
  if (keys.some((k) => !k)) {
    return NextResponse.json({ error: 'Each item must reference a furniture item' }, { status: 400 })
  }
  if (new Set(keys).size > 1) {
    return NextResponse.json({ error: 'All items in a group must have the same furniture' }, { status: 400 })
  }

  const group = await prisma.$transaction(async (tx) => {
    const g = await tx.tableGroup.create({
      data: { setupId: params.setupId, name: name?.trim() || null },
    })
    await tx.setupItem.updateMany({
      where: { id: { in: itemIds } },
      data: { tableGroupId: g.id },
    })
    return g
  })

  return NextResponse.json(group, { status: 201 })
}
