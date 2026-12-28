import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  furnitureInclude,
  toFurnitureView,
  placedCounts,
  normaliseShape,
  parseVertices,
  parseTableNumbers,
  jsonOrNull,
  isFurnitureType,
  writeBom,
} from '@/lib/furniture-server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { findInventoryBlockers } from '@/lib/inventory-usage.server'
import { INVENTORY_IN_USE_ERROR } from '@/lib/inventory-usage'

interface Params { params: { id: string } }

async function loadScoped(id: string, session: Parameters<typeof getAccessibleVenueIds>[0]) {
  const row = await prisma.inventoryItem.findFirst({
    where: { id, deletedAt: null, venueId: { in: getAccessibleVenueIds(session) } },
    include: furnitureInclude,
  })
  return row
}

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const row = await loadScoped(params.id, session)
  if (!row) return NextResponse.json({ error: 'Furniture not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, row.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const placed = await placedCounts(row.venueId)
  return NextResponse.json(toFurnitureView(row, placed.get(row.id) ?? 0))
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const existing = await loadScoped(params.id, session)
  if (!existing) return NextResponse.json({ error: 'Furniture not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const shape = normaliseShape(body.shape ?? existing.elementShape)
  const vertices = parseVertices(body.vertices)

  // A piece can't be seated by itself.
  const chairItemId = body.chairItemId && body.chairItemId !== params.id ? body.chairItemId : null

  const updated = await prisma.$transaction(async (tx) => {
    await tx.inventoryItem.update({
      where: { id: params.id },
      data: {
        ...(typeof body.name === 'string' && body.name.trim()
          ? { name: body.name.trim().toUpperCase() }
          : {}),
        ...(body.categoryId ? { categoryId: body.categoryId } : {}),
        ...(body.totalQty != null ? { totalQty: Number(body.totalQty) || 0 } : {}),
        ...(isFurnitureType(body.furnitureType) ? { furnitureType: body.furnitureType } : {}),
        ...(body.width != null ? { elementWidth: Number(body.width) || 80 } : {}),
        ...(body.depth != null ? { elementDepth: Number(body.depth) || 80 } : {}),
        elementShape: shape,
        // Vertices only mean anything on a polygon; clear them otherwise so a
        // shape switched back to RECTANGLE doesn't keep drawing its old outline.
        elementVertices: shape === 'POLYGON' ? jsonOrNull(vertices) : jsonOrNull(null),
        ...(body.colour !== undefined ? { defaultColour: body.colour } : {}),
        ...(body.defaultChairCount != null
          ? { defaultChairCount: Number(body.defaultChairCount) || 0 }
          : {}),
        ...(body.seatingDensity !== undefined
          ? { seatingDensity: body.seatingDensity != null ? Number(body.seatingDensity) : null }
          : {}),
        ...(body.maxHeadChairs != null ? { maxHeadChairs: Number(body.maxHeadChairs) || 1 } : {}),
        ...(body.tableNumbers !== undefined
          ? { tableNumbers: jsonOrNull(parseTableNumbers(body.tableNumbers)) }
          : {}),
        ...(body.chairItemId !== undefined ? { chairItemId } : {}),
      },
    })

    await writeBom(tx, params.id, body.bomItems)

    return tx.inventoryItem.findUniqueOrThrow({ where: { id: params.id }, include: furnitureInclude })
  })

  const placed = await placedCounts(updated.venueId)
  return NextResponse.json(toFurnitureView(updated, placed.get(updated.id) ?? 0))
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.delete')
  if (denied) return denied

  const existing = await loadScoped(params.id, session)
  if (!existing) return NextResponse.json({ error: 'Furniture not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'ops.inventory.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Deleting furniture that is still on a layout (or referenced by a recipe,
  // purchase record, task, etc.) would break those records, so say what is in
  // the way instead of leaving them pointing at nothing.
  const blockers = await findInventoryBlockers(params.id)
  if (blockers.length > 0) {
    return NextResponse.json(
      { error: INVENTORY_IN_USE_ERROR, blockers },
      { status: 409 },
    )
  }

  await prisma.inventoryItem.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })

  return NextResponse.json({ ok: true })
}
