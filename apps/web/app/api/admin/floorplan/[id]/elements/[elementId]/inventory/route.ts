import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { findAccessiblePlan } from '@/lib/floorplan-scope.server'

interface Params { params: { id: string; elementId: string } }

type ElementAccess =
  | { ok: true; plan: { id: string; venueId: string } }
  | { ok: false; response: NextResponse }

/**
 * #318: load the plan (accessible venue) and confirm the element belongs to it
 * before anything is read or written. A manager must not reach another venue's
 * element by id.
 */
async function loadElementAccess(
  req: NextRequest,
  params: Params['params'],
  permission: 'floorplans.plans.view' | 'floorplans.plans.edit',
): Promise<ElementAccess> {
  const session = await getServerSession(authOptions)
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const denied = await guardAccess(session, req, permission)
  if (denied) return { ok: false, response: denied }

  const lookup = await findAccessiblePlan(params.id, getAccessibleVenueIds(session))
  if ('status' in lookup) {
    return {
      ok: false,
      response: NextResponse.json({ error: lookup.error }, { status: lookup.status }),
    }
  }
  if (!(await staffHasPermission(session.user.id, lookup.plan.venueId, permission))) {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const element = await prisma.floorPlanElement.findFirst({
    where: { id: params.elementId, floorPlanId: lookup.plan.id, deletedAt: null },
    select: { id: true },
  })
  if (!element) {
    return { ok: false, response: NextResponse.json({ error: 'Element not found' }, { status: 404 }) }
  }
  return { ok: true, plan: lookup.plan }
}

export async function GET(req: NextRequest, { params }: Params) {
  const access = await loadElementAccess(req, params, 'floorplans.plans.view')
  if (!access.ok) return access.response

  const items = await prisma.elementInventoryItem.findMany({
    where: { elementId: params.elementId, item: { deletedAt: null } },
    include: { item: { include: { category: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return NextResponse.json(items)
}

export async function PUT(req: NextRequest, { params }: Params) {
  const access = await loadElementAccess(req, params, 'floorplans.plans.edit')
  if (!access.ok) return access.response

  const { assignments } = await req.json()
  if (!Array.isArray(assignments)) {
    return NextResponse.json({ error: 'assignments array is required' }, { status: 400 })
  }

  // #318: an element may only link this venue's inventory — a foreign item id
  // would corrupt another venue's placed counts.
  const itemIds = [
    ...new Set(
      assignments
        .map((a: { itemId?: unknown }) => (typeof a?.itemId === 'string' ? a.itemId.trim() : ''))
        .filter((id: string) => id !== ''),
    ),
  ]
  if (itemIds.length > 0) {
    const items = await prisma.inventoryItem.findMany({
      where: { id: { in: itemIds }, venueId: access.plan.venueId, deletedAt: null },
      select: { id: true },
    })
    if (items.length !== itemIds.length) {
      return NextResponse.json({ error: 'UNKNOWN ITEM' }, { status: 400 })
    }
  }

  const existing = await prisma.elementInventoryItem.findMany({
    where: { elementId: params.elementId },
    select: { id: true, itemId: true },
  })
  const existingMap = new Map(existing.map((e) => [e.itemId, e.id]))
  const incomingIds = new Set(assignments.filter((a: any) => a.itemId).map((a: any) => a.itemId))

  const toDelete = existing.filter((e) => !incomingIds.has(e.itemId)).map((e) => e.id)
  if (toDelete.length > 0) {
    await prisma.elementInventoryItem.deleteMany({ where: { id: { in: toDelete } } })
  }

  for (const a of assignments) {
    const qty = a.quantity ?? 0
    if (existingMap.has(a.itemId)) {
      await prisma.elementInventoryItem.update({
        where: { id: existingMap.get(a.itemId)! },
        data: { quantity: qty },
      })
    } else {
      await prisma.elementInventoryItem.create({
        data: { elementId: params.elementId, itemId: a.itemId, quantity: qty },
      })
    }
  }

  return NextResponse.json({ saved: assignments.length })
}
