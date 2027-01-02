import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { removeItemBarcode } from '@/lib/inventory-barcodes.server'

/**
 * DELETE /api/worker/inventory/[id]/barcodes/[barcodeId] (#703)
 * Soft-delete one barcode owned by a live item in the worker's own venue.
 * `worker.inventory.edit` required.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string; barcodeId: string } },
) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.edit')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!item) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const removed = await removeItemBarcode({
    venueId: session.venueId,
    itemId: item.id,
    barcodeId: params.barcodeId,
  })
  if (!removed) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
