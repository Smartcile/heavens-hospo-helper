// Server half of the inventory-item merge (#705). Loads the master + duplicates
// and every row that references them, runs the pure planner, and executes the
// plan inside one transaction: deletes → re-points → updates → master patch →
// soft-delete duplicates → one RecordMergeEvent audit row. Apply re-reads and
// re-plans inside the transaction; a changed fingerprint (id + updatedAt) is a
// 409 STALE_PREVIEW and a hard block is a 409 MERGE_BLOCKED.

import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import {
  INVENTORY_MERGE_FIELDS,
  inventoryMergeFingerprint,
  planInventoryItemMerge,
  type InventoryMergeChoices,
  type InventoryMergeIssue,
  type InventoryMergePlan,
  type InventoryMergeRecord,
  type InventoryMergeReferences,
  type InventoryMergeTable,
} from './inventory-merge'

type MergeDb = typeof prisma | Prisma.TransactionClient

interface MergeDelegate {
  updateMany(args: unknown): Promise<{ count: number }>
  update(args: unknown): Promise<unknown>
  deleteMany(args: unknown): Promise<{ count: number }>
}

function delegate(db: MergeDb, table: InventoryMergeTable): MergeDelegate {
  return (db as unknown as Record<string, MergeDelegate>)[table]!
}

export class InventoryMergeNotFoundError extends Error {
  readonly code = 'ITEM_NOT_FOUND'
  constructor(message = 'ITEM NOT FOUND') {
    super(message)
    this.name = 'InventoryMergeNotFoundError'
  }
}

export class InventoryMergeHiddenError extends Error {
  readonly code = 'ITEM_HIDDEN'
  constructor(message = 'ITEM IS HIDDEN') {
    super(message)
    this.name = 'InventoryMergeHiddenError'
  }
}

export class InventoryMergeVenueError extends Error {
  readonly code = 'VENUE_MISMATCH'
  constructor(message = 'ITEMS ARE AT DIFFERENT VENUES') {
    super(message)
    this.name = 'InventoryMergeVenueError'
  }
}

export class InventoryMergeStaleError extends Error {
  readonly code = 'STALE_PREVIEW'
  constructor(message = 'THE ITEMS CHANGED SINCE THE PREVIEW — RELOAD AND TRY AGAIN') {
    super(message)
    this.name = 'InventoryMergeStaleError'
  }
}

export class InventoryMergeBlockedError extends Error {
  readonly code = 'MERGE_BLOCKED'
  readonly hardBlocks: InventoryMergeIssue[]
  constructor(hardBlocks: InventoryMergeIssue[]) {
    super('MERGE BLOCKED')
    this.name = 'InventoryMergeBlockedError'
    this.hardBlocks = hardBlocks
  }
}

export class InventoryMergeValidationError extends Error {
  readonly code = 'VALIDATION'
  readonly errors: string[]
  constructor(errors: string[]) {
    super(errors[0] ?? 'INVALID MERGE')
    this.name = 'InventoryMergeValidationError'
    this.errors = errors
  }
}

/** Route error → NextResponse mapping shared by preview/apply. */
export function inventoryMergeErrorResponse(error: unknown): NextResponse {
  if (error instanceof InventoryMergeNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 })
  }
  if (error instanceof InventoryMergeHiddenError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 409 })
  }
  if (error instanceof InventoryMergeVenueError) {
    return NextResponse.json({ error: error.message }, { status: 403 })
  }
  if (error instanceof InventoryMergeStaleError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 409 })
  }
  if (error instanceof InventoryMergeBlockedError) {
    return NextResponse.json(
      { error: error.message, code: error.code, hardBlocks: error.hardBlocks },
      { status: 409 },
    )
  }
  if (error instanceof InventoryMergeValidationError) {
    return NextResponse.json({ error: error.message, errors: error.errors }, { status: 422 })
  }
  throw error
}

export interface ParsedInventoryMergeBody {
  masterId?: string
  duplicateIds?: string[]
  venueId?: string | null
  body?: Record<string, unknown>
}

/** Shared structural validation for preview/apply; returns an error message for a 400. */
export function parseInventoryMergeIds(body: unknown): ParsedInventoryMergeBody | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'INVALID REQUEST BODY' }
  }
  const record = body as Record<string, unknown>
  const masterId = typeof record.masterId === 'string' ? record.masterId.trim() : ''
  if (!masterId) return { error: 'MASTER AND AT LEAST ONE DUPLICATE ARE REQUIRED' }
  if (!Array.isArray(record.duplicateIds) || record.duplicateIds.length === 0) {
    return { error: 'MASTER AND AT LEAST ONE DUPLICATE ARE REQUIRED' }
  }
  const duplicateIds: string[] = []
  for (const entry of record.duplicateIds) {
    if (typeof entry !== 'string' || !entry.trim()) {
      return { error: 'DUPLICATE IDS MUST BE NON-EMPTY STRINGS' }
    }
    duplicateIds.push(entry.trim())
  }
  if (new Set(duplicateIds).size !== duplicateIds.length) {
    return { error: 'DUPLICATE ITEMS MUST BE UNIQUE' }
  }
  if (duplicateIds.includes(masterId)) {
    return { error: 'CANNOT MERGE AN ITEM INTO ITSELF' }
  }
  return {
    masterId,
    duplicateIds,
    venueId: typeof record.venueId === 'string' ? record.venueId : null,
    body: record,
  }
}

export function serializeMergeValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  return value
}

export function serializeMergeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) out[key] = serializeMergeValue(value)
  return out
}

async function loadMergeItems(db: MergeDb, ids: string[]): Promise<InventoryMergeRecord[]> {
  const rows = await db.inventoryItem.findMany({ where: { id: { in: ids } } })
  return (rows as unknown as Record<string, unknown>[]).map((row) => row as InventoryMergeRecord)
}

function resolveMergeItems(
  items: InventoryMergeRecord[],
  masterId: string,
  duplicateIds: string[],
): { master: InventoryMergeRecord; duplicates: InventoryMergeRecord[] } {
  const byId = new Map(items.map((item) => [item.id, item]))
  const ordered: InventoryMergeRecord[] = []
  for (const id of [masterId, ...duplicateIds]) {
    const item = byId.get(id)
    if (!item) throw new InventoryMergeNotFoundError('ITEM NOT FOUND')
    ordered.push(item)
  }
  if (ordered.some((item) => item.deletedAt != null)) {
    throw new InventoryMergeHiddenError('ITEM IS HIDDEN')
  }
  const venues = new Set(ordered.map((item) => item.venueId))
  if (venues.size > 1) throw new InventoryMergeVenueError('ITEMS ARE AT DIFFERENT VENUES')
  return { master: ordered[0]!, duplicates: ordered.slice(1) }
}

/**
 * Load every row that references any of the merged items. Soft-deleted rows
 * are included: a required FK still points at the hidden duplicate, so a later
 * purge would fail unless we re-point/clean them now.
 */
export async function loadInventoryMergeReferences(
  db: MergeDb,
  itemIds: string[],
): Promise<InventoryMergeReferences> {
  const [
    inventoryItemBarcode,
    itemStorageLocation,
    menuItemInventoryItem,
    assetServiceSupplier,
    elementInventoryItem,
    tableProfileItem,
    stocktakeLineItem,
    supplierItemCode,
    menuItemServe,
    menuItemOptionChoice,
    menuMenuItem,
    recipeLineItem,
    purchaseOrderLine,
    supplierInvoiceLine,
    deliveryItem,
    supplierItemAlias,
    supplierPriceMovement,
    collectionPickupLine,
    maintenanceLog,
    task,
    foodSafetyRecord,
    stepInventoryItem,
    recipe,
    stockMovement,
    stockBalance,
    furnitureBomItem,
    setupItem,
    inventoryItem,
    guideStepLink,
  ] = await Promise.all([
    db.inventoryItemBarcode.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, code: true, label: true, deletedAt: true },
    }),
    db.itemStorageLocation.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, sectionId: true, qty: true, notes: true, deletedAt: true },
    }),
    db.menuItemInventoryItem.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: {
        id: true,
        menuItemId: true,
        inventoryItemId: true,
        qty: true,
        note: true,
        qtyBasis: true,
        deletedAt: true,
      },
    }),
    db.assetServiceSupplier.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, supplierId: true, note: true },
    }),
    db.elementInventoryItem.findMany({
      where: { itemId: { in: itemIds } },
      select: { id: true, elementId: true, itemId: true, quantity: true },
    }),
    db.tableProfileItem.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, tableProfileId: true, inventoryItemId: true },
    }),
    db.stocktakeLineItem.findMany({
      where: { itemId: { in: itemIds } },
      select: { id: true, recordId: true, itemId: true, countedQuantity: true, expectedQuantity: true },
    }),
    db.supplierItemCode.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, supplierId: true, inventoryItemId: true, isPreferred: true, deletedAt: true },
    }),
    db.menuItemServe.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, menuItemId: true, inventoryItemId: true, deletedAt: true },
    }),
    db.menuItemOptionChoice.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.menuMenuItem.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, menuId: true, inventoryItemId: true },
    }),
    db.recipeLineItem.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, recipeId: true, inventoryItemId: true },
    }),
    db.purchaseOrderLine.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.supplierInvoiceLine.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.deliveryItem.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.supplierItemAlias.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.supplierPriceMovement.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true, deletedAt: true },
    }),
    db.collectionPickupLine.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, pickupId: true, inventoryItemId: true, qty: true },
    }),
    db.maintenanceLog.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true },
    }),
    db.task.findMany({
      where: { linkedItemId: { in: itemIds } },
      select: { id: true, linkedItemId: true },
    }),
    db.foodSafetyRecord.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true },
    }),
    db.stepInventoryItem.findMany({
      where: { itemId: { in: itemIds } },
      select: { id: true, stepId: true, itemId: true },
    }),
    db.recipe.findMany({
      where: { stockItemId: { in: itemIds } },
      select: { id: true, stockItemId: true },
    }),
    db.stockMovement.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true },
    }),
    db.stockBalance.findMany({
      where: { inventoryItemId: { in: itemIds } },
      select: { id: true, inventoryItemId: true },
    }),
    db.furnitureBomItem.findMany({
      where: {
        OR: [{ furnitureItemId: { in: itemIds } }, { inventoryItemId: { in: itemIds } }],
      },
      select: { id: true, furnitureItemId: true, inventoryItemId: true },
    }),
    db.setupItem.findMany({
      where: { furnitureItemId: { in: itemIds } },
      select: { id: true, furnitureItemId: true },
    }),
    db.inventoryItem.findMany({
      where: { chairItemId: { in: itemIds } },
      select: { id: true, chairItemId: true },
    }),
    db.guideStepLink.findMany({
      where: { kind: 'ITEM', targetId: { in: itemIds } },
      select: { id: true, stepId: true, kind: true, targetId: true },
    }),
  ])

  return {
    inventoryItemBarcode: inventoryItemBarcode as InventoryMergeReferences['inventoryItemBarcode'],
    itemStorageLocation: itemStorageLocation as InventoryMergeReferences['itemStorageLocation'],
    menuItemInventoryItem: menuItemInventoryItem as InventoryMergeReferences['menuItemInventoryItem'],
    assetServiceSupplier: assetServiceSupplier as InventoryMergeReferences['assetServiceSupplier'],
    elementInventoryItem: elementInventoryItem as InventoryMergeReferences['elementInventoryItem'],
    tableProfileItem: tableProfileItem as InventoryMergeReferences['tableProfileItem'],
    stocktakeLineItem: stocktakeLineItem as InventoryMergeReferences['stocktakeLineItem'],
    supplierItemCode: supplierItemCode as InventoryMergeReferences['supplierItemCode'],
    menuItemServe: menuItemServe as InventoryMergeReferences['menuItemServe'],
    menuItemOptionChoice: menuItemOptionChoice as InventoryMergeReferences['menuItemOptionChoice'],
    menuMenuItem: menuMenuItem as InventoryMergeReferences['menuMenuItem'],
    recipeLineItem: recipeLineItem as InventoryMergeReferences['recipeLineItem'],
    purchaseOrderLine: purchaseOrderLine as InventoryMergeReferences['purchaseOrderLine'],
    supplierInvoiceLine: supplierInvoiceLine as InventoryMergeReferences['supplierInvoiceLine'],
    deliveryItem: deliveryItem as InventoryMergeReferences['deliveryItem'],
    supplierItemAlias: supplierItemAlias as InventoryMergeReferences['supplierItemAlias'],
    supplierPriceMovement: supplierPriceMovement as InventoryMergeReferences['supplierPriceMovement'],
    collectionPickupLine: collectionPickupLine as InventoryMergeReferences['collectionPickupLine'],
    maintenanceLog: maintenanceLog as InventoryMergeReferences['maintenanceLog'],
    task: task as InventoryMergeReferences['task'],
    foodSafetyRecord: foodSafetyRecord as InventoryMergeReferences['foodSafetyRecord'],
    stepInventoryItem: stepInventoryItem as InventoryMergeReferences['stepInventoryItem'],
    recipe: recipe as InventoryMergeReferences['recipe'],
    stockMovement: stockMovement as InventoryMergeReferences['stockMovement'],
    stockBalance: stockBalance as InventoryMergeReferences['stockBalance'],
    furnitureBomItem: furnitureBomItem as InventoryMergeReferences['furnitureBomItem'],
    setupItem: setupItem as InventoryMergeReferences['setupItem'],
    inventoryItem: inventoryItem as InventoryMergeReferences['inventoryItem'],
    guideStepLink: guideStepLink as InventoryMergeReferences['guideStepLink'],
  }
}

export interface InventoryMergeFieldPreview {
  key: string
  label: string
  kind: string
  nullable: boolean
  defaultRule: string
  values: Record<string, unknown>
  sourceId: string
  value: unknown
  autoFilled: boolean
  changed: boolean
  sumValue?: number
}

export interface InventoryMergePreview {
  master: Record<string, unknown>
  duplicates: Record<string, unknown>[]
  fields: InventoryMergeFieldPreview[]
  referenceCounts: InventoryMergePlan['referenceCounts']
  conflicts: InventoryMergeIssue[]
  warnings: InventoryMergeIssue[]
  hardBlocks: InventoryMergeIssue[]
  fingerprint: string
}

function buildPreview(
  master: InventoryMergeRecord,
  duplicates: InventoryMergeRecord[],
  plan: InventoryMergePlan,
): InventoryMergePreview {
  const records = [master, ...duplicates]
  const sumValue = records.reduce((sum, record) => {
    const value = Number(record.totalQty)
    return sum + (Number.isFinite(value) ? value : 0)
  }, 0)
  const fields: InventoryMergeFieldPreview[] = INVENTORY_MERGE_FIELDS.map((spec) => {
    const choice = plan.fieldChoices.find((entry) => entry.field === spec.key)
    const values: Record<string, unknown> = {}
    for (const record of records) values[record.id] = serializeMergeValue(record[spec.key])
    return {
      key: spec.key,
      label: spec.label,
      kind: spec.kind,
      nullable: !!spec.nullable,
      defaultRule: spec.defaultRule,
      values,
      sourceId: choice?.sourceId ?? master.id,
      value: serializeMergeValue(choice?.value ?? null),
      autoFilled: choice?.autoFilled ?? false,
      changed: choice?.changed ?? false,
      ...(spec.defaultRule === 'SUM' ? { sumValue } : {}),
    }
  })
  return {
    master: serializeMergeRecord(master),
    duplicates: duplicates.map((duplicate) => serializeMergeRecord(duplicate)),
    fields,
    referenceCounts: plan.referenceCounts,
    conflicts: plan.conflicts,
    warnings: plan.warnings,
    hardBlocks: plan.hardBlocks,
    fingerprint: plan.fingerprint,
  }
}

export interface PreviewInventoryItemMergeInput {
  masterId: string
  duplicateIds: string[]
  venueId: string
}

export async function previewInventoryItemMerge(
  input: PreviewInventoryItemMergeInput,
  client: MergeDb = prisma,
): Promise<InventoryMergePreview> {
  const ids = [input.masterId, ...input.duplicateIds]
  const items = await loadMergeItems(client, ids)
  const { master, duplicates } = resolveMergeItems(items, input.masterId, input.duplicateIds)
  if (master.venueId !== input.venueId) throw new InventoryMergeVenueError('Forbidden')
  const references = await loadInventoryMergeReferences(client, ids)
  const plan = planInventoryItemMerge({ master, duplicates, references })
  if (plan.errors.length > 0) throw new InventoryMergeValidationError(plan.errors)
  return buildPreview(master, duplicates, plan)
}

export interface ApplyInventoryItemMergeInput {
  masterId: string
  duplicateIds: string[]
  choices?: InventoryMergeChoices | null
  fingerprint: string
  venueId: string
  actor?: { id?: string | null; name?: string | null }
  now?: Date
}

export interface ApplyInventoryItemMergeResult {
  ok: true
  masterId: string
  duplicateIds: string[]
  moved: Record<string, number>
  conflicts: InventoryMergeIssue[]
  eventId: string
}

export async function applyInventoryItemMerge(
  input: ApplyInventoryItemMergeInput,
  client: Pick<typeof prisma, '$transaction'> = prisma,
): Promise<ApplyInventoryItemMergeResult> {
  const ids = [input.masterId, ...input.duplicateIds]
  return client.$transaction(
    async (tx) => {
      const items = await loadMergeItems(tx, ids)
      const { master, duplicates } = resolveMergeItems(items, input.masterId, input.duplicateIds)
      if (master.venueId !== input.venueId) throw new InventoryMergeVenueError('Forbidden')

      const fingerprint = inventoryMergeFingerprint([master, ...duplicates])
      if (fingerprint !== input.fingerprint) {
        throw new InventoryMergeStaleError('THE ITEMS CHANGED SINCE THE PREVIEW — RELOAD AND TRY AGAIN')
      }

      const references = await loadInventoryMergeReferences(tx, ids)
      const plan = planInventoryItemMerge({
        master,
        duplicates,
        choices: input.choices ?? {},
        references,
      })
      if (plan.errors.length > 0) throw new InventoryMergeValidationError(plan.errors)
      if (plan.hardBlocks.length > 0) throw new InventoryMergeBlockedError(plan.hardBlocks)

      const moved: Record<string, number> = {}
      const addMoved = (table: string, count: number) => {
        if (count > 0) moved[table] = (moved[table] ?? 0) + count
      }

      // Deletes first so a unique key held by the hidden side is free before a
      // survivor row is re-pointed onto the master.
      for (const op of plan.operations.deletes) {
        const result = await delegate(tx, op.table).deleteMany({
          where: { id: { in: op.rowIds } },
        })
        addMoved(op.table, result.count)
      }
      for (const op of plan.operations.repoints) {
        const result = await delegate(tx, op.table).updateMany({
          where: { id: { in: op.rowIds } },
          data: op.data,
        })
        addMoved(op.table, result.count)
      }
      for (const op of plan.operations.updates) {
        await delegate(tx, op.table).update({
          where: { id: op.rowId },
          data: op.data,
        })
        addMoved(op.table, 1)
      }

      if (Object.keys(plan.masterPatch).length > 0) {
        await tx.inventoryItem.update({
          where: { id: master.id },
          data: plan.masterPatch as unknown as Prisma.InventoryItemUpdateInput,
        })
      }

      const now = input.now ?? new Date()
      // A concurrent merge/hide can remove a duplicate between the re-read and
      // this soft delete. Only live rows count; a short count rolls the whole
      // transaction back as a stale preview instead of hiding a half-merge.
      const softDeleted = await tx.inventoryItem.updateMany({
        where: { id: { in: input.duplicateIds }, deletedAt: null },
        data: { deletedAt: now },
      })
      if (softDeleted.count !== input.duplicateIds.length) {
        throw new InventoryMergeStaleError('THE ITEMS CHANGED SINCE THE PREVIEW — RELOAD AND TRY AGAIN')
      }

      const masterBefore = serializeMergeRecord(master)
      const masterAfter = serializeMergeRecord({ ...master, ...plan.masterPatch })
      const duplicateSnapshots = duplicates.map((duplicate) => ({
        ...serializeMergeRecord(duplicate),
        moved: plan.referenceCounts.perDuplicate[duplicate.id] ?? {},
      }))

      const event = await tx.recordMergeEvent.create({
        data: {
          venueId: master.venueId,
          entityType: 'INVENTORY_ITEM',
          masterId: master.id,
          masterLabel: typeof masterAfter.name === 'string' ? masterAfter.name : '',
          duplicateIds: input.duplicateIds,
          actorId: input.actor?.id ?? null,
          actorName: input.actor?.name ?? null,
          masterBefore: masterBefore as Prisma.InputJsonValue,
          masterAfter: masterAfter as Prisma.InputJsonValue,
          duplicates: duplicateSnapshots as unknown as Prisma.InputJsonValue,
          moved: moved as Prisma.InputJsonValue,
          conflicts: plan.conflicts as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      })

      return {
        ok: true as const,
        masterId: master.id,
        duplicateIds: input.duplicateIds,
        moved,
        conflicts: plan.conflicts,
        eventId: event.id,
      }
    },
    { timeout: 15000 },
  )
}
