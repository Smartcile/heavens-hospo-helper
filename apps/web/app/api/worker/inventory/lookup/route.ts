import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { validateBarcode } from '@/lib/inventory-barcodes'

/**
 * GET /api/worker/inventory/lookup?code=... (#703)
 * Resolve a scanned or typed barcode to the live product linked to it in the
 * worker's own venue. The lookup normalises the code exactly like add/sync
 * (UPC-A zero-pads to GTIN-13). Soft-deleted barcodes and soft-deleted items
 * never resolve. A missing code returns 404 `{ error: 'NOT FOUND', code }`
 * with the normalised code echoed for the not-found state.
 */
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const raw = new URL(req.url).searchParams.get('code') ?? ''
  const validated = validateBarcode(raw)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  const code = validated.code

  const barcode = await prisma.inventoryItemBarcode.findFirst({
    where: {
      venueId: session.venueId,
      code,
      deletedAt: null,
      inventoryItem: { deletedAt: null },
    },
    select: {
      id: true,
      code: true,
      label: true,
      inventoryItem: {
        select: {
          id: true,
          name: true,
          unit: true,
          storageType: true,
          category: { select: { id: true, name: true } },
        },
      },
    },
  })
  if (!barcode) {
    return NextResponse.json({ error: 'NOT FOUND', code }, { status: 404 })
  }

  const { inventoryItem, ...barcodeInfo } = barcode
  return NextResponse.json({
    code,
    barcode: barcodeInfo,
    item: {
      ...inventoryItem,
      category: inventoryItem.category?.name ?? null,
      categoryId: inventoryItem.category?.id ?? null,
    },
  })
}
