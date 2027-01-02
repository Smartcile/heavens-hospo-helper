// DB half of inventory barcode linking (#703). Owns the revive/reassign rule
// for the `@@unique([venueId, code])` key that spans soft-deleted rows:
//   - a code live on another LIVE item in the venue → conflict (409 BARCODE_IN_USE)
//   - a soft-deleted code, or a code whose current item is soft-deleted
//     (the row is still live)                       → revive and reassign
//   - a code already live on this item              → keep / update the label
// Barcodes are owned by the item, so they are never delete blockers and a hard
// delete cascades.

import { prisma, type Prisma } from '@hospo-ops/db'
import {
  BARCODE_IN_USE_CODE,
  BARCODE_IN_USE_ERROR,
  type InventoryBarcode,
  type ParsedBarcode,
} from './inventory-barcodes'

/** Prisma client or transaction client (barcode tables only). */
export type BarcodeClient = Pick<Prisma.TransactionClient, 'inventoryItemBarcode'>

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

/**
 * Live barcodes on other LIVE items in this venue that would block these codes.
 * A live barcode whose current item is soft-deleted is reassignable, so it is
 * not a conflict.
 */
export async function findBarcodeConflicts(
  venueId: string,
  codes: string[],
  targetItemId?: string,
  client: BarcodeClient = prisma,
): Promise<BarcodeConflict[]> {
  if (codes.length === 0) return []
  const rows = await client.inventoryItemBarcode.findMany({
    where: {
      venueId,
      deletedAt: null,
      code: { in: codes },
      inventoryItem: { deletedAt: null },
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
 * live on another LIVE item is a conflict; a soft-deleted row, or a live row
 * whose current item is soft-deleted, is revived and reassigned; a code already
 * live on the same item updates the label when one is supplied.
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
    select: {
      id: true,
      inventoryItemId: true,
      label: true,
      deletedAt: true,
      inventoryItem: { select: { deletedAt: true } },
    },
  })
  if (existing) {
    // A required relation — only treat the row as conflicting when its item is
    // live (a soft-deleted item's live barcode is reassignable).
    const itemIsLive = existing.inventoryItem ? existing.inventoryItem.deletedAt == null : true
    if (existing.deletedAt == null && existing.inventoryItemId !== itemId && itemIsLive) {
      return { ok: false, conflict: { code, itemId: existing.inventoryItemId } }
    }
    const reviving = existing.deletedAt != null || !itemIsLive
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
  /** Optional transaction client so the write joins the caller's transaction. */
  client?: BarcodeClient
}): Promise<InventoryBarcode[]> {
  const { venueId, itemId, barcodes, client = prisma } = params
  const codes = barcodes.map((entry) => entry.code)
  const conflicts = await findBarcodeConflicts(venueId, codes, itemId, client)
  if (conflicts.length > 0) throw new BarcodeConflictError(conflicts[0])

  const existingRows = await client.inventoryItemBarcode.findMany({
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
    await client.inventoryItemBarcode.updateMany({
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
        await client.inventoryItemBarcode.update({
          where: { id: existing.id },
          data: {
            inventoryItemId: itemId,
            label: entry.label,
            deletedAt: null,
          },
        })
      }
    } else {
      await client.inventoryItemBarcode.create({
        data: {
          venueId,
          inventoryItemId: itemId,
          code: entry.code,
          label: entry.label,
        },
      })
    }
  }

  return client.inventoryItemBarcode.findMany({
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
