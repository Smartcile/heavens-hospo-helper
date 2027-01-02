// DB half of inventory barcode linking (#703). Owns the revive/reassign rule
// for the `@@unique([venueId, code])` key that spans soft-deleted rows:
//   - a code live on another item in the venue  → conflict (409 BARCODE_IN_USE)
//   - a soft-deleted code (any item)            → revive and reassign
//   - a code already live on this item          → keep / update the label
// Barcodes are owned by the item, so they are never delete blockers and a hard
// delete cascades.

import { prisma } from '@hospo-ops/db'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  type InventoryBarcode,
  type ParsedBarcode,
} from './inventory-barcodes'

const LIVE_BARCODE_SELECT = { id: true, code: true, label: true } as const

export interface BarcodeConflict {
  code: string
  itemId: string
}

export class BarcodeConflictError extends Error {
  readonly code = BARCODE_IN_USE_CODE
  readonly barcodeCode: string
  readonly itemId: string
  constructor(conflict: BarcodeConflict) {
    super(BARCODE_IN_USE_ERROR)
    this.name = 'BarcodeConflictError'
    this.barcodeCode = conflict.code
    this.itemId = conflict.itemId
  }
}

/** Live barcodes on other items in this venue that would block these codes. */
export async function findBarcodeConflicts(
  venueId: string,
  codes: string[],
  targetItemId?: string,
): Promise<BarcodeConflict[]> {
  if (codes.length === 0) return []
  const rows = await prisma.inventoryItemBarcode.findMany({
    where: {
      venueId,
      deletedAt: null,
      code: { in: codes },
      ...(targetItemId ? { NOT: { inventoryItemId: targetItemId } } : {}),
    },
    select: { code: true, inventoryItemId: true },
  })
  return rows.map((row) => ({ code: row.code, itemId: row.inventoryItemId }))
}

export type AddBarcodeResult =
  | { ok: true; barcode: InventoryBarcode; created: boolean }
  | { ok: false; conflict: BarcodeConflict }

/**
 * Link one barcode to an item (worker add / shared by future slices). A code
 * live on another item is a conflict; a soft-deleted row is revived and
 * reassigned; a code already live on the same item updates the label when one
 * is supplied.
 */
export async function addBarcodeToItem(params: {
  venueId: string
  itemId: string
  code: string
  label: string | null
}): Promise<AddBarcodeResult> {
  const { venueId, itemId, code, label } = params
  const existing = await prisma.inventoryItemBarcode.findFirst({
    where: { venueId, code },
  })
  if (existing) {
    if (existing.deletedAt == null && existing.inventoryItemId !== itemId) {
      return { ok: false, conflict: { code, itemId: existing.inventoryItemId } }
    }
    const reviving = existing.deletedAt != null
    const nextLabel = reviving ? label : (label ?? existing.label ?? null)
    const barcode = await prisma.inventoryItemBarcode.update({
      where: { id: existing.id },
      data: {
        inventoryItemId: itemId,
        label: nextLabel,
        deletedAt: null,
      },
      select: LIVE_BARCODE_SELECT,
    })
    return { ok: true, barcode, created: reviving }
  }
  const barcode = await prisma.inventoryItemBarcode.create({
    data: { venueId, inventoryItemId: itemId, code, label },
    select: LIVE_BARCODE_SELECT,
  })
  return { ok: true, barcode, created: true }
}

/**
 * Replace-set sync for the admin form: create, revive/reassign, update the
 * label and soft-delete anything removed. Throws BarcodeConflictError before
 * writing anything if any code is live on another item in the venue.
 */
export async function syncItemBarcodes(params: {
  venueId: string
  itemId: string
  barcodes: ParsedBarcode[]
}): Promise<InventoryBarcode[]> {
  const { venueId, itemId, barcodes } = params
  const codes = barcodes.map((entry) => entry.code)
  const conflicts = await findBarcodeConflicts(venueId, codes, itemId)
  if (conflicts.length > 0) throw new BarcodeConflictError(conflicts[0])

  const existingRows = await prisma.inventoryItemBarcode.findMany({
    where: {
      venueId,
      ...(codes.length > 0
        ? {
            OR: [
              { code: { in: codes } },
              { inventoryItemId: itemId, deletedAt: null },
            ],
          }
        : { inventoryItemId: itemId, deletedAt: null }),
    },
  })
  const byCode = new Map(existingRows.map((row) => [row.code, row]))
  const desiredCodes = new Set(codes)

  // Soft-delete live rows that are no longer in the desired set.
  const removed = existingRows
    .filter(
      (row) =>
        row.deletedAt == null &&
        row.inventoryItemId === itemId &&
        !desiredCodes.has(row.code),
    )
    .map((row) => row.id)
  if (removed.length > 0) {
    await prisma.inventoryItemBarcode.updateMany({
      where: { id: { in: removed } },
      data: { deletedAt: new Date() },
    })
  }

  for (const entry of barcodes) {
    const existing = byCode.get(entry.code)
    if (existing) {
      const needsUpdate =
        existing.deletedAt != null ||
        existing.inventoryItemId !== itemId ||
        (existing.label ?? null) !== entry.label
      if (needsUpdate) {
        await prisma.inventoryItemBarcode.update({
          where: { id: existing.id },
          data: {
            inventoryItemId: itemId,
            label: entry.label,
            deletedAt: null,
          },
        })
      }
    } else {
      await prisma.inventoryItemBarcode.create({
        data: {
          venueId,
          inventoryItemId: itemId,
          code: entry.code,
          label: entry.label,
        },
      })
    }
  }

  return prisma.inventoryItemBarcode.findMany({
    where: { venueId, inventoryItemId: itemId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: LIVE_BARCODE_SELECT,
  })
}

/** Soft-delete one barcode owned by the item (venue-scoped). */
export async function removeItemBarcode(params: {
  venueId: string
  itemId: string
  barcodeId: string
}): Promise<boolean> {
  const { venueId, itemId, barcodeId } = params
  const row = await prisma.inventoryItemBarcode.findFirst({
    where: { id: barcodeId, venueId, inventoryItemId: itemId, deletedAt: null },
    select: { id: true },
  })
  if (!row) return false
  await prisma.inventoryItemBarcode.update({
    where: { id: row.id },
    data: { deletedAt: new Date() },
  })
  return true
}
