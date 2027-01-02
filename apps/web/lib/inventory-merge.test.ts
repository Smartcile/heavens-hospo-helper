import { describe, expect, it } from 'vitest'
import {
  INVENTORY_MERGE_SUM_SOURCE,
  inventoryMergeFingerprint,
  planInventoryItemMerge,
  summariseInventoryMergeReferences,
  type InventoryMergePlan,
  type InventoryMergeRecord,
  type InventoryMergeReferences,
} from '@/lib/inventory-merge'

function item(id: string, over: Record<string, unknown> = {}): InventoryMergeRecord {
  return {
    id,
    venueId: 'v1',
    name: id.toUpperCase(),
    categoryId: 'c1',
    unit: 'EA',
    defaultParLevel: 0,
    totalQty: 0,
    updatedAt: new Date('2027-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...over,
  }
}

function repoints(plan: InventoryMergePlan, table: string) {
  return plan.operations.repoints.filter((op) => op.table === table)
}
function updates(plan: InventoryMergePlan, table: string) {
  return plan.operations.updates.filter((op) => op.table === table)
}
function deletes(plan: InventoryMergePlan, table: string) {
  return plan.operations.deletes.filter((op) => op.table === table)
}

describe('planInventoryItemMerge — fields and validation', () => {
  it('auto-fills blank master fields from the first duplicate with a value and sums totalQty', () => {
    const master = item('m1', { storageNotes: null, allergyInfo: '', totalQty: 3 })
    const d1 = item('d1', { storageNotes: 'TOP SHELF', allergyInfo: 'GLUTEN', totalQty: 2 })
    const d2 = item('d2', { storageNotes: 'BACK ROOM', totalQty: 5 })

    const plan = planInventoryItemMerge({ master, duplicates: [d1, d2] })

    expect(plan.ok).toBe(true)
    expect(plan.errors).toEqual([])
    expect(plan.duplicateIds).toEqual(['d1', 'd2'])
    expect(plan.masterPatch).toMatchObject({
      storageNotes: 'TOP SHELF',
      allergyInfo: 'GLUTEN',
      totalQty: 10,
    })
    expect(plan.masterPatch).not.toHaveProperty('name')
    const notes = plan.fieldChoices.find((c) => c.field === 'storageNotes')!
    expect(notes).toMatchObject({ sourceId: 'd1', value: 'TOP SHELF', autoFilled: true, changed: true })
    const total = plan.fieldChoices.find((c) => c.field === 'totalQty')!
    expect(total).toMatchObject({ sourceId: INVENTORY_MERGE_SUM_SOURCE, value: 10, autoFilled: false, changed: true })
  })

  it('supports a per-field override and leaves unchanged fields out of the patch', () => {
    const master = item('m1', { name: 'FLOUR', totalQty: 3, unit: 'EA' })
    const d1 = item('d1', { name: 'FLOUR 1KG', totalQty: 2, unit: 'KG' })
    const d2 = item('d2', { name: 'PLAIN FLOUR', totalQty: 5, unit: 'BAG' })

    const plan = planInventoryItemMerge({
      master,
      duplicates: [d1, d2],
      choices: {
        name: { sourceId: 'd2' },
        unit: { sourceId: 'm1' },
        totalQty: { sourceId: 'd1' },
      },
    })

    expect(plan.ok).toBe(true)
    expect(plan.masterPatch).toMatchObject({ name: 'PLAIN FLOUR', totalQty: 2 })
    expect(plan.masterPatch).not.toHaveProperty('unit')
    expect(plan.fieldChoices.find((c) => c.field === 'name')).toMatchObject({
      sourceId: 'd2',
      value: 'PLAIN FLOUR',
      changed: true,
    })
    expect(plan.fieldChoices.find((c) => c.field === 'unit')).toMatchObject({
      sourceId: 'm1',
      changed: false,
    })
  })

  it('rejects unknown fields, immutable fields, bad sources and malformed choices', () => {
    const master = item('m1')
    const d1 = item('d1')

    const unknown = planInventoryItemMerge({ master, duplicates: [d1], choices: { nope: { sourceId: 'd1' } } })
    expect(unknown.ok).toBe(false)
    expect(unknown.errors.join(' ')).toContain('UNKNOWN FIELD: nope')

    const readOnly = planInventoryItemMerge({ master, duplicates: [d1], choices: { id: { sourceId: 'd1' } } })
    expect(readOnly.ok).toBe(false)
    expect(readOnly.errors.join(' ')).toContain('READ-ONLY')

    const crossVenue = planInventoryItemMerge({
      master,
      duplicates: [d1],
      choices: { name: { sourceId: 'outside' } },
    })
    expect(crossVenue.ok).toBe(false)
    expect(crossVenue.errors.join(' ')).toContain('OUTSIDE THIS MERGE')

    const malformed = planInventoryItemMerge({
      master,
      duplicates: [d1],
      choices: { name: null as unknown as { sourceId: string } },
    })
    expect(malformed.ok).toBe(false)
    expect(malformed.errors.join(' ')).toContain('INVALID CHOICE FOR NAME')
  })

  it('rejects <2 records, a self merge, duplicate ids, cross-venue and deleted records', () => {
    expect(planInventoryItemMerge({ master: item('m1'), duplicates: [] }).ok).toBe(false)
    expect(
      planInventoryItemMerge({ master: item('m1'), duplicates: [item('m1')] }).errors.join(' '),
    ).toContain('ITSELF')
    expect(
      planInventoryItemMerge({ master: item('m1'), duplicates: [item('d1'), item('d1')] }).errors.join(' '),
    ).toContain('UNIQUE')
    expect(
      planInventoryItemMerge({ master: item('m1'), duplicates: [item('d1', { venueId: 'v2' })] }).errors.join(' '),
    ).toContain('DIFFERENT VENUES')
    expect(
      planInventoryItemMerge({
        master: item('m1'),
        duplicates: [item('d1', { deletedAt: new Date('2027-01-02') })],
      }).errors.join(' '),
    ).toContain('DELETED ITEMS CANNOT BE MERGED')
  })

  it('hard-blocks a negative totalQty sum', () => {
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: -4 }),
      duplicates: [item('d1', { totalQty: -2 })],
    })
    expect(plan.hardBlocks.map((b) => b.code)).toContain('NEGATIVE_TOTAL_QTY')
  })
})

describe('inventoryMergeFingerprint', () => {
  it('is stable across ordering and changes when updatedAt changes', () => {
    const a = item('m1', { updatedAt: new Date('2027-01-01T10:00:00.000Z') })
    const b = item('d1', { updatedAt: new Date('2027-01-01T11:00:00.000Z') })
    const fp1 = inventoryMergeFingerprint([a, b])
    const fp2 = inventoryMergeFingerprint([b, a])
    expect(fp1).toBe(fp2)
    expect(inventoryMergeFingerprint([a, { ...b, updatedAt: new Date('2027-01-02T00:00:00.000Z') }])).not.toBe(fp1)
  })
})

describe('planInventoryItemMerge — reference collisions', () => {
  it('unions live barcodes onto the master and leaves soft-deleted codes on the loser', () => {
    const refs: InventoryMergeReferences = {
      inventoryItemBarcode: [
        { id: 'bc1', inventoryItemId: 'd1', code: '001', deletedAt: null },
        { id: 'bc2', inventoryItemId: 'd1', code: '002', deletedAt: new Date('2027-01-01') },
        { id: 'bc3', inventoryItemId: 'm1', code: '003', deletedAt: null },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(plan.ok).toBe(true)
    expect(repoints(plan, 'inventoryItemBarcode')).toEqual([
      { table: 'inventoryItemBarcode', rowIds: ['bc1'], data: { inventoryItemId: 'm1' } },
    ])
    expect(plan.referenceCounts.perDuplicate.d1.inventoryItemBarcode).toBe(2)
  })

  it('keeps the master storage location for the same section (filling blanks) and drops the duplicate row', () => {
    const refs: InventoryMergeReferences = {
      itemStorageLocation: [
        { id: 'sl1', inventoryItemId: 'm1', sectionId: 'sec1', qty: null, notes: null, deletedAt: null },
        { id: 'sl2', inventoryItemId: 'd1', sectionId: 'sec1', qty: 4, notes: 'TOP SHELF', deletedAt: null },
        { id: 'sl3', inventoryItemId: 'd1', sectionId: 'sec2', qty: 1, notes: null, deletedAt: null },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(updates(plan, 'itemStorageLocation')).toContainEqual({
      table: 'itemStorageLocation',
      rowId: 'sl1',
      data: { qty: 4, notes: 'TOP SHELF' },
    })
    expect(deletes(plan, 'itemStorageLocation')).toContainEqual({
      table: 'itemStorageLocation',
      rowIds: ['sl2'],
    })
    expect(repoints(plan, 'itemStorageLocation')).toContainEqual({
      table: 'itemStorageLocation',
      rowIds: ['sl3'],
      data: { inventoryItemId: 'm1' },
    })
    expect(plan.conflicts.map((c) => c.code)).toContain('STORAGE_LOCATION_DEDUPED')
  })

  it('dedupes menu product links, reviving a soft-deleted master link', () => {
    const refs: InventoryMergeReferences = {
      menuItemInventoryItem: [
        {
          id: 'ml1',
          menuItemId: 'p1',
          inventoryItemId: 'm1',
          deletedAt: new Date('2027-01-01'),
          qty: null,
          note: null,
          qtyBasis: null,
        },
        {
          id: 'ml2',
          menuItemId: 'p1',
          inventoryItemId: 'd1',
          deletedAt: null,
          qty: 2,
          note: 'GARNISH',
          qtyBasis: null,
        },
        {
          id: 'ml3',
          menuItemId: 'p2',
          inventoryItemId: 'd1',
          deletedAt: null,
          qty: null,
          note: null,
          qtyBasis: null,
        },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(updates(plan, 'menuItemInventoryItem')).toContainEqual({
      table: 'menuItemInventoryItem',
      rowId: 'ml1',
      data: { deletedAt: null, qty: 2, note: 'GARNISH' },
    })
    expect(deletes(plan, 'menuItemInventoryItem')).toContainEqual({
      table: 'menuItemInventoryItem',
      rowIds: ['ml2'],
    })
    expect(repoints(plan, 'menuItemInventoryItem')).toContainEqual({
      table: 'menuItemInventoryItem',
      rowIds: ['ml3'],
      data: { inventoryItemId: 'm1' },
    })
  })

  it('dedupes asset service suppliers, floor plan elements, legacy BOM, menu lines and training links', () => {
    const refs: InventoryMergeReferences = {
      assetServiceSupplier: [
        { id: 'as1', inventoryItemId: 'm1', supplierId: 's1' },
        { id: 'as2', inventoryItemId: 'd1', supplierId: 's1' },
        { id: 'as3', inventoryItemId: 'd1', supplierId: 's2' },
      ],
      elementInventoryItem: [
        { id: 'el1', elementId: 'e1', itemId: 'm1', quantity: 2 },
        { id: 'el2', elementId: 'e1', itemId: 'd1', quantity: 2 },
      ],
      tableProfileItem: [
        { id: 'tp1', tableProfileId: 't1', inventoryItemId: 'm1' },
        { id: 'tp2', tableProfileId: 't1', inventoryItemId: 'd1' },
      ],
      menuMenuItem: [
        { id: 'mm1', menuId: 'menu1', inventoryItemId: 'm1' },
        { id: 'mm2', menuId: 'menu1', inventoryItemId: 'd1' },
        { id: 'mm3', menuId: 'menu2', inventoryItemId: 'd1' },
      ],
      stepInventoryItem: [
        { id: 'st1', stepId: 'step1', itemId: 'm1' },
        { id: 'st2', stepId: 'step1', itemId: 'd1' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(deletes(plan, 'assetServiceSupplier')[0].rowIds).toEqual(['as2'])
    expect(repoints(plan, 'assetServiceSupplier')[0].rowIds).toEqual(['as3'])
    expect(deletes(plan, 'elementInventoryItem')[0].rowIds).toEqual(['el2'])
    expect(deletes(plan, 'tableProfileItem')[0].rowIds).toEqual(['tp2'])
    expect(deletes(plan, 'menuMenuItem')[0].rowIds).toEqual(['mm2'])
    expect(repoints(plan, 'menuMenuItem')[0]).toMatchObject({ rowIds: ['mm3'], data: { inventoryItemId: 'm1' } })
    expect(deletes(plan, 'stepInventoryItem')[0].rowIds).toEqual(['st2'])
    expect(plan.conflicts.map((c) => c.code)).toEqual(
      expect.arrayContaining([
        'SERVICE_SUPPLIER_DEDUPED',
        'FLOOR_PLAN_ELEMENT_DEDUPED',
        'LEGACY_TABLE_BOM_DEDUPED',
        'MENU_LINE_DEDUPED',
        'TRAINING_STEP_LINK_DEDUPED',
      ]),
    )
  })

  it('sums stocktake lines and recomputes variance; sums collection pickup quantities', () => {
    const refs: InventoryMergeReferences = {
      stocktakeLineItem: [
        { id: 'sk1', recordId: 'rec1', itemId: 'm1', countedQuantity: 5, expectedQuantity: 4 },
        { id: 'sk2', recordId: 'rec1', itemId: 'd1', countedQuantity: 2, expectedQuantity: 1 },
        { id: 'sk3', recordId: 'rec2', itemId: 'd1', countedQuantity: 8, expectedQuantity: 6 },
      ],
      collectionPickupLine: [
        { id: 'cp1', pickupId: 'p1', inventoryItemId: 'm1', qty: 2 },
        { id: 'cp2', pickupId: 'p1', inventoryItemId: 'd1', qty: 3 },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(updates(plan, 'stocktakeLineItem')).toContainEqual({
      table: 'stocktakeLineItem',
      rowId: 'sk1',
      data: { countedQuantity: 7, expectedQuantity: 5, variance: 2 },
    })
    expect(deletes(plan, 'stocktakeLineItem')).toContainEqual({ table: 'stocktakeLineItem', rowIds: ['sk2'] })
    expect(repoints(plan, 'stocktakeLineItem')).toContainEqual({
      table: 'stocktakeLineItem',
      rowIds: ['sk3'],
      data: { itemId: 'm1' },
    })
    expect(updates(plan, 'collectionPickupLine')).toContainEqual({
      table: 'collectionPickupLine',
      rowId: 'cp1',
      data: { qty: 5 },
    })
    expect(deletes(plan, 'collectionPickupLine')).toContainEqual({
      table: 'collectionPickupLine',
      rowIds: ['cp2'],
    })
    expect(plan.conflicts.map((c) => c.code)).toContain('STOCKTAKE_LINE_SUMMED')
    expect(plan.conflicts.map((c) => c.code)).toContain('COLLECTION_LINE_SUMMED')
  })

  it('supplier codes prefer the single preferred row, otherwise the master row', () => {
    const preferredRefs: InventoryMergeReferences = {
      supplierItemCode: [
        { id: 'sc1', supplierId: 's1', inventoryItemId: 'm1', isPreferred: false, deletedAt: null },
        { id: 'sc2', supplierId: 's1', inventoryItemId: 'd1', isPreferred: true, deletedAt: null },
      ],
    }
    const preferredPlan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: preferredRefs,
    })
    expect(deletes(preferredPlan, 'supplierItemCode')).toContainEqual({
      table: 'supplierItemCode',
      rowIds: ['sc1'],
    })
    expect(repoints(preferredPlan, 'supplierItemCode')).toContainEqual({
      table: 'supplierItemCode',
      rowIds: ['sc2'],
      data: { inventoryItemId: 'm1' },
    })

    const plainRefs: InventoryMergeReferences = {
      supplierItemCode: [
        { id: 'sc1', supplierId: 's1', inventoryItemId: 'm1', isPreferred: false, deletedAt: null },
        { id: 'sc2', supplierId: 's1', inventoryItemId: 'd1', isPreferred: false, deletedAt: null },
        { id: 'sc3', supplierId: 's2', inventoryItemId: 'd1', isPreferred: false, deletedAt: null },
      ],
    }
    const plainPlan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: plainRefs,
    })
    expect(deletes(plainPlan, 'supplierItemCode')).toContainEqual({
      table: 'supplierItemCode',
      rowIds: ['sc2'],
    })
    expect(repoints(plainPlan, 'supplierItemCode')).toContainEqual({
      table: 'supplierItemCode',
      rowIds: ['sc3'],
      data: { inventoryItemId: 'm1' },
    })
  })

  it('re-points plain relation tables and warns on duplicate recipe lines and serves', () => {
    const refs: InventoryMergeReferences = {
      recipeLineItem: [
        { id: 'rl1', recipeId: 'r1', inventoryItemId: 'm1' },
        { id: 'rl2', recipeId: 'r1', inventoryItemId: 'd1' },
        { id: 'rl3', recipeId: 'r2', inventoryItemId: 'd1' },
      ],
      menuItemServe: [
        { id: 'sv1', menuItemId: 'p1', inventoryItemId: 'm1', deletedAt: null },
        { id: 'sv2', menuItemId: 'p1', inventoryItemId: 'd1', deletedAt: null },
      ],
      menuItemOptionChoice: [{ id: 'oc1', inventoryItemId: 'd1', deletedAt: null }],
      purchaseOrderLine: [{ id: 'po1', inventoryItemId: 'd1' }],
      supplierInvoiceLine: [{ id: 'inv1', inventoryItemId: 'd1' }],
      deliveryItem: [{ id: 'di1', inventoryItemId: 'd1' }],
      supplierItemAlias: [{ id: 'al1', inventoryItemId: 'd1' }],
      supplierPriceMovement: [{ id: 'pm1', inventoryItemId: 'd1' }],
      maintenanceLog: [{ id: 'mlog1', inventoryItemId: 'd1' }],
      task: [{ id: 't1', linkedItemId: 'd1' }],
      foodSafetyRecord: [{ id: 'fs1', inventoryItemId: 'd1' }],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(repoints(plan, 'recipeLineItem')[0].rowIds).toEqual(['rl2', 'rl3'])
    expect(repoints(plan, 'menuItemServe')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'menuItemOptionChoice')[0].rowIds).toEqual(['oc1'])
    expect(repoints(plan, 'purchaseOrderLine')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'supplierInvoiceLine')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'deliveryItem')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'supplierItemAlias')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'supplierPriceMovement')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'maintenanceLog')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(repoints(plan, 'task')[0]).toMatchObject({ rowIds: ['t1'], data: { linkedItemId: 'm1' } })
    expect(repoints(plan, 'foodSafetyRecord')[0].data).toEqual({ inventoryItemId: 'm1' })
    expect(plan.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['DUPLICATE_RECIPE_LINES', 'DUPLICATE_SERVES']),
    )
  })

  it('handles furniture BOM re-pointing, dedupe and self-BOM drop', () => {
    const refs: InventoryMergeReferences = {
      furnitureBomItem: [
        { id: 'fb1', furnitureItemId: 'm1', inventoryItemId: 'child1' },
        { id: 'fb2', furnitureItemId: 'd1', inventoryItemId: 'child1' },
        { id: 'fb3', furnitureItemId: 'd1', inventoryItemId: 'child2' },
        { id: 'fb4', furnitureItemId: 'm1', inventoryItemId: 'd1' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(deletes(plan, 'furnitureBomItem')).toContainEqual({
      table: 'furnitureBomItem',
      rowIds: ['fb2'],
    })
    expect(deletes(plan, 'furnitureBomItem')).toContainEqual({
      table: 'furnitureBomItem',
      rowIds: ['fb4'],
    })
    expect(repoints(plan, 'furnitureBomItem')).toContainEqual({
      table: 'furnitureBomItem',
      rowIds: ['fb3'],
      data: { furnitureItemId: 'm1' },
    })
    expect(plan.conflicts.map((c) => c.code)).toEqual(
      expect.arrayContaining(['FURNITURE_BOM_DEDUPED', 'FURNITURE_BOM_SELF']),
    )
  })

  it('clears a self-referencing master chair and re-points other items', () => {
    const refs: InventoryMergeReferences = {
      inventoryItem: [
        { id: 'm1', chairItemId: 'd1' },
        { id: 'd1', chairItemId: null },
        { id: 'other', chairItemId: 'd1' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1, chairItemId: 'd1' }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(plan.masterPatch.chairItemId).toBeNull()
    expect(plan.conflicts.map((c) => c.code)).toContain('SELF_CHAIR_REFERENCE')
    expect(repoints(plan, 'inventoryItem')).toContainEqual({
      table: 'inventoryItem',
      rowIds: ['other'],
      data: { chairItemId: 'm1' },
    })
  })

  it('moves guide step links and dedupes links on the same step', () => {
    const refs: InventoryMergeReferences = {
      guideStepLink: [
        { id: 'gl1', stepId: 's1', kind: 'ITEM', targetId: 'm1' },
        { id: 'gl2', stepId: 's1', kind: 'ITEM', targetId: 'd1' },
        { id: 'gl3', stepId: 's2', kind: 'ITEM', targetId: 'd1' },
        { id: 'gl4', stepId: 's3', kind: 'TASK', targetId: 'd1' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(deletes(plan, 'guideStepLink')[0].rowIds).toEqual(['gl2'])
    expect(repoints(plan, 'guideStepLink')).toContainEqual({
      table: 'guideStepLink',
      rowIds: ['gl3'],
      data: { targetId: 'm1' },
    })
    expect(plan.conflicts.map((c) => c.code)).toContain('GUIDE_LINK_DEDUPED')
  })

  it('re-points setup placements and supports 3+ duplicates into one master', () => {
    const refs: InventoryMergeReferences = {
      setupItem: [{ id: 'si1', furnitureItemId: 'd2' }],
      recipeLineItem: [
        { id: 'rl1', recipeId: 'r1', inventoryItemId: 'd1' },
        { id: 'rl2', recipeId: 'r1', inventoryItemId: 'd2' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 }), item('d2', { totalQty: 3 })],
      references: refs,
    })
    expect(plan.ok).toBe(true)
    expect(plan.duplicateIds).toEqual(['d1', 'd2'])
    expect(plan.masterPatch.totalQty).toBe(6)
    expect(repoints(plan, 'setupItem')[0]).toMatchObject({
      rowIds: ['si1'],
      data: { furnitureItemId: 'm1' },
    })
    expect(repoints(plan, 'recipeLineItem')[0].rowIds).toEqual(['rl1', 'rl2'])
  })
})

describe('planInventoryItemMerge — hard blocks', () => {
  it('transfers a single stocked recipe backing a duplicate', () => {
    const refs: InventoryMergeReferences = {
      recipe: [{ id: 'rec-stock', stockItemId: 'd1' }],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(plan.hardBlocks).toEqual([])
    expect(updates(plan, 'recipe')).toContainEqual({
      table: 'recipe',
      rowId: 'rec-stock',
      data: { stockItemId: 'm1' },
    })
    expect(plan.conflicts.map((c) => c.code)).toContain('STOCKED_RECIPE_TRANSFERRED')
  })

  it('hard-blocks when both items back a stocked recipe', () => {
    const refs: InventoryMergeReferences = {
      recipe: [
        { id: 'rec-m', stockItemId: 'm1' },
        { id: 'rec-d', stockItemId: 'd1' },
      ],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: refs,
    })
    expect(plan.hardBlocks.map((b) => b.code)).toContain('STOCKED_RECIPE')
    expect(plan.hardBlocks.find((b) => b.code === 'STOCKED_RECIPE')!.message).toContain('UNSTOCK')
  })

  it('hard-blocks when stock ledger rows exist on either item', () => {
    const withMovement = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: { stockMovement: [{ id: 'sm1', inventoryItemId: 'm1' }] },
    })
    expect(withMovement.hardBlocks.map((b) => b.code)).toContain('STOCK_LEDGER')

    const withBalance = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 })],
      references: { stockBalance: [{ id: 'sb1', inventoryItemId: 'd1' }] },
    })
    expect(withBalance.hardBlocks.map((b) => b.code)).toContain('STOCK_LEDGER')
  })
})

describe('reference counts and summaries', () => {
  it('reports counts by table and per duplicate with human labels', () => {
    const refs: InventoryMergeReferences = {
      recipeLineItem: [
        { id: 'rl1', recipeId: 'r1', inventoryItemId: 'd1' },
        { id: 'rl2', recipeId: 'r2', inventoryItemId: 'd1' },
      ],
      purchaseOrderLine: [{ id: 'po1', inventoryItemId: 'd2' }],
      inventoryItemBarcode: [{ id: 'bc1', inventoryItemId: 'd1', code: '123' }],
    }
    const plan = planInventoryItemMerge({
      master: item('m1', { totalQty: 1 }),
      duplicates: [item('d1', { totalQty: 2 }), item('d2', { totalQty: 3 })],
      references: refs,
    })
    expect(plan.referenceCounts.byTable).toMatchObject({
      recipeLineItem: 2,
      purchaseOrderLine: 1,
      inventoryItemBarcode: 1,
    })
    expect(plan.referenceCounts.perDuplicate.d1.recipeLineItem).toBe(2)
    expect(plan.referenceCounts.perDuplicate.d2.purchaseOrderLine).toBe(1)
    expect(
      summariseInventoryMergeReferences({ recipeLineItem: 2, purchaseOrderLine: 1, inventoryItemBarcode: 3 }),
    ).toBe('Used in 2 recipe lines · 1 purchase order line · 3 barcodes')
    expect(summariseInventoryMergeReferences({})).toBe('Not used anywhere yet')
  })
})
