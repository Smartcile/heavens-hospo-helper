import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { workerProfileAllows } from '@/lib/worker-access.server'
import { resolveOnHand } from '@/lib/inventory-stock'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  parseBarcodeInput,
  type InventoryBarcode,
} from '@/lib/inventory-barcodes'
import {
  BarcodeConflictError,
  findBarcodeConflicts,
  syncItemBarcodes,
  type BarcodeConflict,
} from '@/lib/inventory-barcodes.server'

const STORAGE_TYPES = ['AMBIENT', 'CHILLED', 'FROZEN'] as const
type WorkerStorageType = (typeof STORAGE_TYPES)[number]

const PRODUCT_NAME_MAX_LENGTH = 120
const UNIT_MAX_LENGTH = 20
const ALLERGY_INFO_MAX_LENGTH = 200
const IMAGE_URL_MAX_LENGTH = 2048
const MAX_IMAGES = 10
const MAX_BARCODES = 10
/** Prisma `Int` is a signed 32-bit integer. */
const STOCK_INT_MAX = 2_147_483_647
const STORAGE_TYPE_ERROR = 'STORAGE TYPE MUST BE AMBIENT, CHILLED OR FROZEN'
const INVALID_CATEGORY_ERROR =
  'CATEGORY MUST BE A LIVE CATEGORY IN THIS VENUE OR A BUILT-IN CATEGORY'

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

function parseProductName(value: unknown): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: 'NAME REQUIRED' }
  const name = value.replace(/\s+/g, ' ').trim().toUpperCase()
  if (!name) return { ok: false, error: 'NAME REQUIRED' }
  if (name.length > PRODUCT_NAME_MAX_LENGTH) {
    return { ok: false, error: `NAME MUST BE ${PRODUCT_NAME_MAX_LENGTH} CHARACTERS OR FEWER` }
  }
  return { ok: true, value: name }
}

function parseUnit(value: unknown): ParseResult<string> {
  if (value === undefined || value === null) return { ok: true, value: 'EA' }
  if (typeof value !== 'string') return { ok: false, error: 'UNIT MUST BE TEXT' }
  const unit = value.trim().toUpperCase()
  if (!unit) return { ok: true, value: 'EA' }
  if (unit.length > UNIT_MAX_LENGTH) {
    return { ok: false, error: `UNIT MUST BE ${UNIT_MAX_LENGTH} CHARACTERS OR FEWER` }
  }
  return { ok: true, value: unit }
}

function parseStorageType(value: unknown): ParseResult<WorkerStorageType> {
  if (value === undefined || value === null) return { ok: true, value: 'AMBIENT' }
  if (typeof value !== 'string') return { ok: false, error: STORAGE_TYPE_ERROR }
  const upper = value.trim().toUpperCase()
  if (!upper) return { ok: true, value: 'AMBIENT' }
  if ((STORAGE_TYPES as readonly string[]).includes(upper)) {
    return { ok: true, value: upper as WorkerStorageType }
  }
  return { ok: false, error: STORAGE_TYPE_ERROR }
}

function parseNonNegativeInt(value: unknown, label: string): ParseResult<number> {
  if (value === undefined || value === null) return { ok: true, value: 0 }
  if (typeof value === 'string' && value.trim() === '') return { ok: true, value: 0 }
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    return { ok: false, error: `${label} MUST BE A NON-NEGATIVE WHOLE NUMBER` }
  }
  if (n > STOCK_INT_MAX) {
    return { ok: false, error: `${label} MUST BE ${STOCK_INT_MAX} OR LESS` }
  }
  return { ok: true, value: n }
}

function parseAllergyInfo(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'ALLERGY INFO MUST BE TEXT' }
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return { ok: true, value: null }
  if (text.length > ALLERGY_INFO_MAX_LENGTH) {
    return {
      ok: false,
      error: `ALLERGY INFO MUST BE ${ALLERGY_INFO_MAX_LENGTH} CHARACTERS OR FEWER`,
    }
  }
  return { ok: true, value: text }
}

function parseImageUrls(value: unknown): ParseResult<string[]> {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value)) return { ok: false, error: 'IMAGES MUST BE A LIST' }
  if (value.length > MAX_IMAGES) {
    return { ok: false, error: `TOO MANY IMAGES (MAX ${MAX_IMAGES})` }
  }
  const urls: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') return { ok: false, error: 'IMAGE URL MUST BE TEXT' }
    const url = raw.trim()
    if (!url) continue
    if (url.length > IMAGE_URL_MAX_LENGTH) {
      return {
        ok: false,
        error: `IMAGE URL TOO LONG (MAX ${IMAGE_URL_MAX_LENGTH} CHARACTERS)`,
      }
    }
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'IMAGE URL MUST START WITH HTTP:// OR HTTPS://' }
    }
    try {
      new URL(url)
    } catch {
      return { ok: false, error: 'IMAGE URL IS NOT VALID' }
    }
    if (!urls.includes(url)) urls.push(url)
  }
  return { ok: true, value: urls }
}

interface WorkerBarcodeConflict extends BarcodeConflict {
  itemName: string | null
}

async function withItemNames(conflicts: BarcodeConflict[]): Promise<WorkerBarcodeConflict[]> {
  if (conflicts.length === 0) return []
  const ids = [...new Set(conflicts.map((conflict) => conflict.itemId))]
  const items = await prisma.inventoryItem.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  })
  const names = new Map(items.map((item) => [item.id, item.name] as const))
  return conflicts.map((conflict) => ({
    code: conflict.code,
    itemId: conflict.itemId,
    itemName: names.get(conflict.itemId) ?? null,
  }))
}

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

/**
 * POST /api/worker/inventory (#704)
 * Create a product from the worker app (manual entry or a scanned barcode).
 * `worker.inventory.edit` required; the venue is always the session venue.
 * Only the fields the worker form owns are accepted (name, category, unit,
 * storage type, opening quantity `totalQty`, par level, allergy info, remote
 * image URLs, barcodes) — supplier/cost/UOM/furniture/keg fields are never
 * accepted here. An opening quantity writes `totalQty` only (no ledger
 * posting, #116 out of scope).
 *
 * A live barcode on another item in the venue → 409 `BARCODE_IN_USE` with
 * `conflicts: [{ code, itemId, itemName }]`. A code taken between the
 * pre-check and `syncItemBarcodes` → the freshly created item is soft-deleted
 * and rolled back, then 409.
 */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.inventory.edit')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const input =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}

  const nameResult = parseProductName(input.name)
  if (!nameResult.ok) return NextResponse.json({ error: nameResult.error }, { status: 400 })

  const categoryId = typeof input.categoryId === 'string' ? input.categoryId.trim() : ''
  if (!categoryId) return NextResponse.json({ error: 'CATEGORY REQUIRED' }, { status: 400 })

  const unitResult = parseUnit(input.unit)
  if (!unitResult.ok) return NextResponse.json({ error: unitResult.error }, { status: 400 })
  const storageResult = parseStorageType(input.storageType)
  if (!storageResult.ok) return NextResponse.json({ error: storageResult.error }, { status: 400 })
  const totalQtyResult = parseNonNegativeInt(input.totalQty, 'ON HAND')
  if (!totalQtyResult.ok) {
    return NextResponse.json({ error: totalQtyResult.error }, { status: 400 })
  }
  const parResult = parseNonNegativeInt(input.defaultParLevel, 'PAR LEVEL')
  if (!parResult.ok) return NextResponse.json({ error: parResult.error }, { status: 400 })
  const allergyResult = parseAllergyInfo(input.allergyInfo)
  if (!allergyResult.ok) {
    return NextResponse.json({ error: allergyResult.error }, { status: 400 })
  }
  const imagesResult = parseImageUrls(input.imageUrls)
  if (!imagesResult.ok) return NextResponse.json({ error: imagesResult.error }, { status: 400 })

  const parsedBarcodes = parseBarcodeInput(input.barcodes)
  if (!parsedBarcodes.ok) return NextResponse.json({ error: parsedBarcodes.error }, { status: 400 })
  if (parsedBarcodes.items.length > MAX_BARCODES) {
    return NextResponse.json(
      { error: `TOO MANY BARCODES (MAX ${MAX_BARCODES})` },
      { status: 400 },
    )
  }

  const category = await prisma.inventoryCategory.findFirst({
    where: {
      id: categoryId,
      deletedAt: null,
      OR: [{ venueId: session.venueId }, { venueId: null, isBuiltIn: true }],
    },
    select: { id: true },
  })
  if (!category) return NextResponse.json({ error: INVALID_CATEGORY_ERROR }, { status: 400 })

  const venueId = session.venueId
  if (parsedBarcodes.items.length > 0) {
    const conflicts = await findBarcodeConflicts(
      venueId,
      parsedBarcodes.items.map((entry) => entry.code),
    )
    if (conflicts.length > 0) {
      return NextResponse.json(
        {
          error: BARCODE_IN_USE_ERROR,
          code: BARCODE_IN_USE_CODE,
          conflicts: await withItemNames(conflicts),
        },
        { status: 409 },
      )
    }
  }

  const created = await prisma.inventoryItem.create({
    data: {
      venueId,
      name: nameResult.value,
      categoryId: category.id,
      unit: unitResult.value,
      storageType: storageResult.value,
      totalQty: totalQtyResult.value,
      defaultParLevel: parResult.value,
      allergyInfo: allergyResult.value,
      ...(imagesResult.value.length > 0 ? { imageUrls: imagesResult.value } : {}),
    },
  })

  let savedBarcodes: InventoryBarcode[] = []
  if (parsedBarcodes.items.length > 0) {
    try {
      savedBarcodes = await syncItemBarcodes({
        venueId,
        itemId: created.id,
        barcodes: parsedBarcodes.items,
      })
    } catch (e) {
      if (e instanceof BarcodeConflictError) {
        // A code was taken between the pre-check and the write. Nothing can
        // reference the fresh item yet, so soft-delete it instead of a hard
        // delete and report the conflict.
        await prisma.inventoryItem
          .update({ where: { id: created.id }, data: { deletedAt: new Date() } })
          .catch(() => {})
        return NextResponse.json(
          {
            error: BARCODE_IN_USE_ERROR,
            code: BARCODE_IN_USE_CODE,
            conflicts: await withItemNames([{ code: e.barcodeCode, itemId: e.itemId }]),
          },
          { status: 409 },
        )
      }
      throw e
    }
  }

  return NextResponse.json(
    {
      item: {
        ...created,
        barcodes: savedBarcodes,
        onHand: resolveOnHand({
          totalQty: created.totalQty,
          unit: created.unit,
          stockBalance: null,
        }),
      },
    },
    { status: 201 },
  )
}
