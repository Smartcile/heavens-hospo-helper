import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.inventory.restore')
  if (denied) return denied

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, deletedAt: { not: null } },
  })
  if (!item) return NextResponse.json({ error: 'Not found or not deleted' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.inventory.restore'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Merge is irreversible in-app (#705): a duplicate merged into a master can
  // never be restored — restoring it would resurrect the duplicate alongside
  // the master with its references already re-pointed.
  const mergeEvent = await prisma.recordMergeEvent.findFirst({
    where: {
      venueId: item.venueId,
      entityType: 'INVENTORY_ITEM',
      duplicateIds: { has: params.id },
      deletedAt: null,
    },
    select: { id: true },
  })
  if (mergeEvent) {
    return NextResponse.json(
      { error: 'THIS ITEM WAS MERGED INTO ANOTHER ITEM', code: 'ITEM_MERGED' },
      { status: 409 },
    )
  }

  await prisma.inventoryItem.update({
    where: { id: params.id },
    data: { deletedAt: null },
  })

  return NextResponse.json({ ok: true })
}
