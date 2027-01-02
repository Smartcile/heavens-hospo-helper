import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { ensureBuiltInInventoryCategories } from '@/lib/inventory-category-defaults.server'

/**
 * GET /api/worker/inventory/categories (#704)
 * Live inventory categories a worker can pick when creating a product: the
 * global built-ins (lazily seeded like the admin categories route) plus the
 * venue's own categories, ordered built-ins first then alphabetically.
 * `worker.inventory.edit` required. A separate route so the #703 list payload
 * stays untouched.
 */
export async function GET(_req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.edit')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  await ensureBuiltInInventoryCategories(prisma)

  const categories = await prisma.inventoryCategory.findMany({
    where: {
      deletedAt: null,
      OR: [{ venueId: null, isBuiltIn: true }, { venueId: session.venueId }],
    },
    orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
    select: { id: true, name: true, tab: true, isBuiltIn: true },
  })
  return NextResponse.json({ categories })
}
