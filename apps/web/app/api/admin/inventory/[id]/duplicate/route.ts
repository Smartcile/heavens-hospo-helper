import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params { params: { id: string } }

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.duplicate')
  if (denied) return denied

  const original = await prisma.inventoryItem.findFirst({
    where: { id: params.id, deletedAt: null },
  })
  if (!original) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (!sessionCanAccessVenue(session, original.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, original.venueId, 'ops.inventory.duplicate'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const copy = await prisma.inventoryItem.create({
    data: {
      venueId: original.venueId,
      categoryId: original.categoryId,
      name: `${original.name} (COPY)`,
      unit: original.unit,
      defaultParLevel: original.defaultParLevel,
      totalQty: original.totalQty,
      furnitureType: original.furnitureType,
      elementWidth: original.elementWidth,
      elementDepth: original.elementDepth,
      elementShape: original.elementShape,
      defaultColour: original.defaultColour,
      defaultChairCount: original.defaultChairCount,
    },
  })
  return NextResponse.json(copy, { status: 201 })
}
