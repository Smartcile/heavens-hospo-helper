import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerProfileAllows } from '@/lib/worker-access.server'
import { resolveOnHand } from '@/lib/inventory-stock'

/**
 * GET /api/worker/inventory (#703)
 * Live inventory items for the worker's own venue with their category, unit,
 * storage type and live barcodes. Optional `?q=` filters by name.
 * Returns `{ items, canEdit }` — `canEdit` mirrors `worker.inventory.edit` so
 * the phone can gate the add/remove/link controls. Each item carries
 * `onHand: { qty, unit }` (#704) — live ledger balance, else `totalQty`.
 */
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const q = (new URL(req.url).searchParams.get('q') ?? '').trim()
  const rows = await prisma.inventoryItem.findMany({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}),
    },
    select: {
      id: true,
      name: true,
      unit: true,
      storageType: true,
      totalQty: true,
      stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
      category: { select: { id: true, name: true } },
      barcodes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, code: true, label: true },
      },
    },
    orderBy: { name: 'asc' },
  })
  const items = rows.map(({ totalQty, stockBalance, ...item }) => ({
    ...item,
    onHand: resolveOnHand({ totalQty, unit: item.unit, stockBalance }),
  }))
  const canEdit = await workerProfileAllows(session, 'worker.inventory.edit')
  return NextResponse.json({ items, canEdit })
}
