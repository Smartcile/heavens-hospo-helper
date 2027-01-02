import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerProfileAllows } from '@/lib/worker-access.server'
import { getInventoryUsageDetail } from '@/lib/inventory-usage.server'
import { resolveOnHand } from '@/lib/inventory-stock'

/**
 * GET /api/worker/inventory/[id] (#703)
 * Product detail for one live item in the worker's own venue: name, category,
 * unit, storage type, on-hand stock, storage locations, live barcodes and
 * where-used detail (recipes, menu products, serves / how to serve, menus). A
 * cross-venue or soft-deleted item is a 404. `onHand` added in #704: live
 * ledger balance when present, else `totalQty`.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const item = await prisma.inventoryItem.findFirst({
    where: { id: params.id, venueId: session.venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      unit: true,
      storageType: true,
      totalQty: true,
      stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
      category: { select: { id: true, name: true } },
      storageLocations: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          qty: true,
          notes: true,
          section: {
            select: {
              id: true,
              name: true,
              department: { select: { name: true } },
            },
          },
        },
      },
      barcodes: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, code: true, label: true },
      },
    },
  })
  if (!item) return NextResponse.json({ error: 'NOT FOUND' }, { status: 404 })

  const [usage, canEdit] = await Promise.all([
    getInventoryUsageDetail(item.id),
    workerProfileAllows(session, 'worker.inventory.edit'),
  ])

  return NextResponse.json({
    item: {
      id: item.id,
      name: item.name,
      unit: item.unit,
      storageType: item.storageType,
      category: item.category?.name ?? null,
      categoryId: item.category?.id ?? null,
      onHand: resolveOnHand({
        totalQty: item.totalQty,
        unit: item.unit,
        stockBalance: item.stockBalance,
      }),
      storageLocations: item.storageLocations.map((loc) => ({
        id: loc.id,
        sectionName: loc.section?.name ?? null,
        departmentName: loc.section?.department?.name ?? null,
        qty: loc.qty ?? null,
        notes: loc.notes ?? null,
      })),
      barcodes: item.barcodes,
    },
    usage,
    canEdit,
  })
}
