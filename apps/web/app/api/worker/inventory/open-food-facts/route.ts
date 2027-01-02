import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  validateBarcode,
} from '@/lib/inventory-barcodes'
import { lookupOpenFoodFacts } from '@/lib/open-food-facts.server'

/**
 * GET /api/worker/inventory/open-food-facts?code=... (#704)
 * Server-side Open Food Facts prefill for the worker create-product form.
 * `worker.inventory.edit` required. Read-only: never writes to the database;
 * lookup never saves — the worker reviews and SAVEs explicitly.
 *
 * Order of checks:
 *   1. invalid code → 400
 *   2. code already live on a live item in this venue → 409 `BARCODE_IN_USE`
 *      with `{ item: { id, name } }` so the phone can open the existing product
 *      (never create a duplicate); the OFF API is not called
 *   3. otherwise 200 `{ code, status, draft, source? }` where status is
 *      `found` (with draft + `source: 'open-food-facts'`), `no_match` or
 *      `unavailable` (draft null).
 */
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.edit')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const raw = new URL(req.url).searchParams.get('code') ?? ''
  const validated = validateBarcode(raw)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  const code = validated.code

  const existing = await prisma.inventoryItemBarcode.findFirst({
    where: {
      venueId: session.venueId,
      code,
      deletedAt: null,
      inventoryItem: { deletedAt: null },
    },
    select: {
      code: true,
      inventoryItem: { select: { id: true, name: true } },
    },
  })
  if (existing) {
    return NextResponse.json(
      {
        error: BARCODE_IN_USE_ERROR,
        code: BARCODE_IN_USE_CODE,
        item: { id: existing.inventoryItem.id, name: existing.inventoryItem.name },
      },
      { status: 409 },
    )
  }

  const result = await lookupOpenFoodFacts(code)
  if (result.status === 'found') {
    return NextResponse.json({
      code,
      status: 'found',
      draft: result.draft,
      source: 'open-food-facts',
    })
  }
  return NextResponse.json({ code, status: result.status, draft: null })
}
