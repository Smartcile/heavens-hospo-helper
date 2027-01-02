import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  validateBarcode,
  validateBarcodeLabel,
} from '@/lib/inventory-barcodes'
import { addBarcodeToItem } from '@/lib/inventory-barcodes.server'

/**
 * POST /api/worker/inventory/[id]/barcodes (#703)
 * Link a scanned or typed code (with an optional EACH / CASE label) to a live
 * item in the worker's own venue. `worker.inventory.edit` required.
 * 409 BARCODE_IN_USE when the code is live on another item in the venue.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.edit')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!item) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const body = await req.json().catch(() => null)
  const codeResult = validateBarcode(body?.code)
  if (!codeResult.ok) {
    return NextResponse.json({ error: codeResult.error }, { status: 400 })
  }
  const labelResult = validateBarcodeLabel(body?.label ?? null)
  if (!labelResult.ok) {
    return NextResponse.json({ error: labelResult.error }, { status: 400 })
  }

  const result = await addBarcodeToItem({
    venueId: session.venueId,
    itemId: item.id,
    code: codeResult.code,
    label: labelResult.label,
  })
  if (!result.ok) {
    return NextResponse.json(
      { error: BARCODE_IN_USE_ERROR, code: BARCODE_IN_USE_CODE },
      { status: 409 },
    )
  }
  return NextResponse.json({ barcode: result.barcode }, { status: result.created ? 201 : 200 })
}
