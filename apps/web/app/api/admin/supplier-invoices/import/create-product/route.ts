import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolvePurchasingVenue } from '@/lib/purchasing-api'
import { normaliseInvoiceText } from '@/lib/invoice-match'
import { ALLERGY_INFO_MAX_LENGTH } from '@/lib/allergen-mapping'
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
type StorageTypeValue = (typeof STORAGE_TYPES)[number]

const PRODUCT_NAME_MAX_LENGTH = 120
const UNIT_MAX_LENGTH = 20
const MAX_BARCODES = 10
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

function parseStorageType(value: unknown): ParseResult<StorageTypeValue> {
  if (value === undefined || value === null) return { ok: true, value: 'AMBIENT' }
  if (typeof value !== 'string') return { ok: false, error: STORAGE_TYPE_ERROR }
  const upper = value.trim().toUpperCase()
  if (!upper) return { ok: true, value: 'AMBIENT' }
  if ((STORAGE_TYPES as readonly string[]).includes(upper)) {
    return { ok: true, value: upper as StorageTypeValue }
  }
  return { ok: false, error: STORAGE_TYPE_ERROR }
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

/** Cost price is stored ex-GST (always, per #717 tax decision). */
function parseCostPrice(value: unknown): ParseResult<number | null> {
  if (value === undefined || value === null || value === '') return { ok: true, value: null }
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : Number.NaN
  if (typeof value === 'string' && value.trim() === '') return { ok: true, value: null }
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, error: 'COST PRICE MUST BE A NON-NEGATIVE NUMBER' }
  }
  return { ok: true, value: n }
}

interface NamedBarcodeConflict extends BarcodeConflict {
  itemName: string | null
}

async function withItemNames(conflicts: BarcodeConflict[]): Promise<NamedBarcodeConflict[]> {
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

function conflictResponse(conflicts: NamedBarcodeConflict[]) {
  return NextResponse.json(
    {
      error: BARCODE_IN_USE_ERROR,
      code: BARCODE_IN_USE_CODE,
      conflicts,
    },
    { status: 409 },
  )
}

/**
 * POST /api/admin/supplier-invoices/import/create-product (#717 slice 1)
 * CREATE PRODUCT from an unmatched invoice line. Gates on BOTH
 * `ops.purchasing.create` and `ops.inventory.create`. Validates the reviewed
 * manual form, then in one transaction creates the `InventoryItem` (+ barcodes
 * with the shared 409 conflict rule), upserts `SupplierItemCode` (SKU →
 * item, `purchasePrice` = ex-GST cost price) when a SKU exists and upserts
 * `SupplierItemAlias` (normalised description → item, source IMPORT).
 * Never changes stock and never writes a price movement (#116/#704).
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.purchasing.create')
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const input =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}

  const venueId = resolvePurchasingVenue(
    session.user,
    typeof input.venueId === 'string' ? input.venueId : null,
  )
  if (!venueId) return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.purchasing.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const supplierId = typeof input.supplierId === 'string' ? input.supplierId.trim() : ''
  if (!supplierId) return NextResponse.json({ error: 'supplierId is required' }, { status: 400 })

  const nameResult = parseProductName(input.name)
  if (!nameResult.ok) return NextResponse.json({ error: nameResult.error }, { status: 400 })

  const categoryId = typeof input.categoryId === 'string' ? input.categoryId.trim() : ''
  if (!categoryId) return NextResponse.json({ error: 'CATEGORY REQUIRED' }, { status: 400 })

  const unitResult = parseUnit(input.unit)
  if (!unitResult.ok) return NextResponse.json({ error: unitResult.error }, { status: 400 })
  const storageResult = parseStorageType(input.storageType)
  if (!storageResult.ok) return NextResponse.json({ error: storageResult.error }, { status: 400 })
  const allergyResult = parseAllergyInfo(input.allergyInfo)
  if (!allergyResult.ok) {
    return NextResponse.json({ error: allergyResult.error }, { status: 400 })
  }
  const costResult = parseCostPrice(input.costPrice)
  if (!costResult.ok) return NextResponse.json({ error: costResult.error }, { status: 400 })

  const parsedBarcodes = parseBarcodeInput(input.barcodes)
  if (!parsedBarcodes.ok) {
    return NextResponse.json({ error: parsedBarcodes.error }, { status: 400 })
  }
  if (parsedBarcodes.items.length > MAX_BARCODES) {
    return NextResponse.json(
      { error: `TOO MANY BARCODES (MAX ${MAX_BARCODES})` },
      { status: 400 },
    )
  }

  const supplier = await prisma.supplier.findFirst({
    where: { id: supplierId, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!supplier) {
    return NextResponse.json({ error: 'Supplier not found for this venue' }, { status: 400 })
  }

  const category = await prisma.inventoryCategory.findFirst({
    where: {
      id: categoryId,
      deletedAt: null,
      OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
    },
    select: { id: true, name: true, tab: true },
  })
  if (!category) {
    return NextResponse.json({ error: INVALID_CATEGORY_ERROR }, { status: 400 })
  }

  if (parsedBarcodes.items.length > 0) {
    const conflicts = await findBarcodeConflicts(
      venueId,
      parsedBarcodes.items.map((entry) => entry.code),
    )
    if (conflicts.length > 0) {
      return conflictResponse(await withItemNames(conflicts))
    }
  }

  const supplierSku = typeof input.supplierSku === 'string' ? input.supplierSku.trim() : ''
  const description =
    typeof input.description === 'string' ? input.description.replace(/\s+/g, ' ').trim() : ''
  const aliasKey = normaliseInvoiceText(description)

  type CreatedResult = {
    item: {
      id: string
      name: string
      categoryId: string
      unit: string
      storageType: StorageTypeValue
      costPrice: number | null
      allergyInfo: string | null
      supplierId: string | null
      densityGramsPerMl: number | null
      weightPerUnitGrams: number | null
    }
    barcodes: InventoryBarcode[]
    supplierCodeSaved: boolean
    aliasSaved: boolean
  }

  let result: CreatedResult
  try {
    result = await prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.create({
        data: {
          venueId,
          name: nameResult.value,
          categoryId: category.id,
          unit: unitResult.value,
          storageType: storageResult.value,
          totalQty: 0,
          defaultParLevel: 0,
          costPrice: costResult.value,
          allergyInfo: allergyResult.value,
          supplierId: supplier.id,
        },
      })

      const savedBarcodes =
        parsedBarcodes.items.length > 0
          ? await syncItemBarcodes({
              venueId,
              itemId: item.id,
              barcodes: parsedBarcodes.items,
              client: tx,
            })
          : []

      let supplierCodeSaved = false
      if (supplierSku) {
        await tx.supplierItemCode.upsert({
          where: {
            supplierId_inventoryItemId: { supplierId: supplier.id, inventoryItemId: item.id },
          },
          update: {
            supplierSku,
            purchasePrice: costResult.value,
            deletedAt: null,
          },
          create: {
            supplierId: supplier.id,
            inventoryItemId: item.id,
            supplierSku,
            purchasePrice: costResult.value,
          },
        })
        supplierCodeSaved = true
      }

      let aliasSaved = false
      if (aliasKey) {
        await tx.supplierItemAlias.upsert({
          where: {
            supplierId_normalisedTextKey: { supplierId: supplier.id, normalisedTextKey: aliasKey },
          },
          update: { inventoryItemId: item.id, source: 'IMPORT', deletedAt: null },
          create: {
            supplierId: supplier.id,
            normalisedTextKey: aliasKey,
            inventoryItemId: item.id,
            source: 'IMPORT',
          },
        })
        aliasSaved = true
      }

      return {
        item: {
          id: item.id,
          name: item.name,
          categoryId: item.categoryId,
          unit: item.unit,
          storageType: storageResult.value,
          costPrice: item.costPrice ?? costResult.value,
          allergyInfo: item.allergyInfo ?? allergyResult.value,
          supplierId: item.supplierId ?? supplier.id,
          densityGramsPerMl: item.densityGramsPerMl ?? null,
          weightPerUnitGrams: item.weightPerUnitGrams ?? null,
        },
        barcodes: savedBarcodes,
        supplierCodeSaved,
        aliasSaved,
      }
    })
  } catch (e) {
    if (e instanceof BarcodeConflictError) {
      return conflictResponse(
        await withItemNames([{ code: e.barcodeCode, itemId: e.itemId }]),
      )
    }
    throw e
  }

  return NextResponse.json(
    {
      item: {
        ...result.item,
        category: { id: category.id, name: category.name, tab: category.tab ?? null },
        barcodes: result.barcodes,
      },
      supplierCodeSaved: result.supplierCodeSaved,
      aliasSaved: result.aliasSaved,
    },
    { status: 201 },
  )
}
