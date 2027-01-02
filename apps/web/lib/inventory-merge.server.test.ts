import { describe, expect, it, vi } from 'vitest'

vi.mock('@hospo-ops/db', () => ({ prisma: {} }))

import { inventoryMergeFingerprint } from './inventory-merge'
import {
  applyInventoryItemMerge,
  InventoryMergeBlockedError,
  InventoryMergeHiddenError,
  InventoryMergeNotFoundError,
  InventoryMergeStaleError,
  InventoryMergeValidationError,
  InventoryMergeVenueError,
  previewInventoryItemMerge,
} from './inventory-merge.server'
import { createInventoryMergeMockPrisma, inventoryMergeItem } from '@/test-helpers/inventory-merge-prisma'

type PreviewClient = Parameters<typeof previewInventoryItemMerge>[1]
type ApplyClient = Parameters<typeof applyInventoryItemMerge>[1]

function mockRefs() {
  return {
    inventoryItemBarcode: [
      { id: 'bc1', inventoryItemId: 'd1', code: '001', label: null, deletedAt: null },
    ],
    recipeLineItem: [
      { id: 'rl-d1', recipeId: 'r1', inventoryItemId: 'd1' },
      { id: 'rl-d2', recipeId: 'r2', inventoryItemId: 'd2' },
    ],
    stocktakeLineItem: [
      { id: 'sk-m', recordId: 'rec1', itemId: 'm1', countedQuantity: 2, expectedQuantity: 1 },
      { id: 'sk-d1', recordId: 'rec1', itemId: 'd1', countedQuantity: 3, expectedQuantity: 2 },
    ],
    supplierItemCode: [
      { id: 'sc-m', supplierId: 's1', inventoryItemId: 'm1', isPreferred: false, deletedAt: null },
      { id: 'sc-d1', supplierId: 's1', inventoryItemId: 'd1', isPreferred: true, deletedAt: null },
    ],
    menuItemServe: [
      { id: 'sv-d1', menuItemId: 'p1', inventoryItemId: 'd1', deletedAt: null },
    ],
  }
}

describe('applyInventoryItemMerge', () => {
  it('re-points every FK, sums collisions, patches the master, soft-deletes duplicates and writes the audit row', async () => {
    const items = [
      inventoryMergeItem('m1', { name: 'MASTER ITEM', totalQty: 2 }),
      inventoryMergeItem('d1', { name: 'DUP ONE', totalQty: 3 }),
      inventoryMergeItem('d2', { name: 'DUP TWO', totalQty: 1 }),
    ]
    const mock = createInventoryMergeMockPrisma({ items, references: mockRefs(), eventId: 'merge-evt-1' })
    const fingerprint = inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[])
    const now = new Date('2027-01-03T00:00:00.000Z')

    const result = await applyInventoryItemMerge(
      {
        masterId: 'm1',
        duplicateIds: ['d1', 'd2'],
        choices: { name: { sourceId: 'd1' } },
        fingerprint,
        venueId: 'v1',
        actor: { id: 'a1', name: 'ADMIN ONE' },
        now,
      },
      mock.prisma as unknown as ApplyClient,
    )

    expect(result).toMatchObject({
      ok: true,
      masterId: 'm1',
      duplicateIds: ['d1', 'd2'],
      eventId: 'merge-evt-1',
    })
    expect(mock.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 15000 })
    expect(mock.prisma.$transaction).toHaveBeenCalledTimes(1)

    // Re-pointed relations
    expect(mock.delegates.inventoryItemBarcode.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['bc1'] } },
      data: { inventoryItemId: 'm1' },
    })
    expect(mock.delegates.recipeLineItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['rl-d1', 'rl-d2'] } },
      data: { inventoryItemId: 'm1' },
    })
    expect(mock.delegates.menuItemServe.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['sv-d1'] } },
      data: { inventoryItemId: 'm1' },
    })

    // Stocktake collision summed onto the master row, loser line deleted
    expect(mock.delegates.stocktakeLineItem.update).toHaveBeenCalledWith({
      where: { id: 'sk-m' },
      data: { countedQuantity: 5, expectedQuantity: 3, variance: 2 },
    })
    expect(mock.delegates.stocktakeLineItem.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['sk-d1'] } },
    })

    // Supplier code preferred loser wins: hidden master row deleted BEFORE the move
    expect(mock.delegates.supplierItemCode.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['sc-m'] } },
    })
    expect(mock.delegates.supplierItemCode.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['sc-d1'] } },
      data: { inventoryItemId: 'm1' },
    })
    expect(
      mock.delegates.supplierItemCode.deleteMany.mock.invocationCallOrder[0],
    ).toBeLessThan(mock.delegates.supplierItemCode.updateMany.mock.invocationCallOrder[0])

    // Master patch (name override + totalQty sum) and soft-deleted duplicates
    expect(mock.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { name: 'DUP ONE', totalQty: 6 },
    })
    expect(mock.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1', 'd2'] }, deletedAt: null },
      data: { deletedAt: now },
    })
    expect(mock.inventoryItem.delete).not.toHaveBeenCalled()

    expect(result.moved).toMatchObject({
      inventoryItemBarcode: 1,
      recipeLineItem: 2,
      menuItemServe: 1,
      stocktakeLineItem: 2,
      supplierItemCode: 2,
    })
    expect(result.conflicts.map((conflict) => conflict.code)).toEqual(
      expect.arrayContaining(['STOCKTAKE_LINE_SUMMED', 'SUPPLIER_CODE_DEDUPED']),
    )

    const createCall = mock.recordMergeEvent.create.mock.calls[0]![0] as {
      data: Record<string, unknown>
      select: Record<string, boolean>
    }
    expect(createCall.select).toEqual({ id: true })
    expect(createCall.data).toMatchObject({
      venueId: 'v1',
      entityType: 'INVENTORY_ITEM',
      masterId: 'm1',
      masterLabel: 'DUP ONE',
      duplicateIds: ['d1', 'd2'],
      actorId: 'a1',
      actorName: 'ADMIN ONE',
      masterBefore: expect.objectContaining({ id: 'm1', name: 'MASTER ITEM', totalQty: 2 }),
      masterAfter: expect.objectContaining({ id: 'm1', name: 'DUP ONE', totalQty: 6 }),
      moved: expect.objectContaining({ inventoryItemBarcode: 1, recipeLineItem: 2 }),
    })
    const duplicates = createCall.data.duplicates as Record<string, unknown>[]
    expect(duplicates).toHaveLength(2)
    expect(duplicates[0]).toMatchObject({
      id: 'd1',
      moved: expect.objectContaining({ inventoryItemBarcode: 1, recipeLineItem: 1 }),
    })
    expect(duplicates[1]).toMatchObject({
      id: 'd2',
      moved: expect.objectContaining({ recipeLineItem: 1 }),
    })
  })

  it('rejects a stale fingerprint without writing anything', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { totalQty: 2 }),
    ]
    const mock = createInventoryMergeMockPrisma({ items })

    await expect(
      applyInventoryItemMerge(
        {
          masterId: 'm1',
          duplicateIds: ['d1'],
          fingerprint: 'not-the-fingerprint',
          venueId: 'v1',
        },
        mock.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeStaleError)

    expect(mock.inventoryItem.update).not.toHaveBeenCalled()
    expect(mock.inventoryItem.updateMany).not.toHaveBeenCalled()
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
    expect(mock.delegates.recipeLineItem.updateMany).not.toHaveBeenCalled()
  })

  it('rolls back as STALE_PREVIEW when the duplicate soft-delete count is short (concurrent apply)', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { totalQty: 2 }),
      inventoryMergeItem('d2', { totalQty: 3 }),
    ]
    const mock = createInventoryMergeMockPrisma({ items })
    mock.inventoryItem.updateMany.mockResolvedValueOnce({ count: 1 })
    const fingerprint = inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[])
    const now = new Date('2027-01-03T00:00:00.000Z')

    await expect(
      applyInventoryItemMerge(
        {
          masterId: 'm1',
          duplicateIds: ['d1', 'd2'],
          fingerprint,
          venueId: 'v1',
          now,
        },
        mock.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeStaleError)

    expect(mock.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1', 'd2'] }, deletedAt: null },
      data: { deletedAt: now },
    })
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('rejects a hard block (stock ledger rows) without writing anything', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { totalQty: 2 }),
    ]
    const mock = createInventoryMergeMockPrisma({
      items,
      references: { stockMovement: [{ id: 'sm1', inventoryItemId: 'd1' }] },
    })
    const fingerprint = inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[])

    const error = await applyInventoryItemMerge(
      {
        masterId: 'm1',
        duplicateIds: ['d1'],
        fingerprint,
        venueId: 'v1',
      },
      mock.prisma as unknown as ApplyClient,
    ).catch((err) => err)

    expect(error).toBeInstanceOf(InventoryMergeBlockedError)
    expect((error as InventoryMergeBlockedError).hardBlocks.map((block) => block.code)).toContain(
      'STOCK_LEDGER',
    )
    expect(mock.inventoryItem.update).not.toHaveBeenCalled()
    expect(mock.inventoryItem.updateMany).not.toHaveBeenCalled()
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('rejects invalid choices before writing', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { totalQty: 2 }),
    ]
    const mock = createInventoryMergeMockPrisma({ items })
    const fingerprint = inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[])

    await expect(
      applyInventoryItemMerge(
        {
          masterId: 'm1',
          duplicateIds: ['d1'],
          choices: { name: { sourceId: 'stranger' } },
          fingerprint,
          venueId: 'v1',
        },
        mock.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeValidationError)

    expect(mock.inventoryItem.update).not.toHaveBeenCalled()
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('rejects missing, hidden and cross-venue items', async () => {
    const mockMissing = createInventoryMergeMockPrisma({ items: [inventoryMergeItem('m1')] })
    await expect(
      applyInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['gone'], fingerprint: 'x', venueId: 'v1' },
        mockMissing.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeNotFoundError)

    const hiddenItems = [
      inventoryMergeItem('m1'),
      inventoryMergeItem('d1', { deletedAt: new Date('2027-01-02') }),
    ]
    const mockHidden = createInventoryMergeMockPrisma({ items: hiddenItems })
    await expect(
      applyInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'x', venueId: 'v1' },
        mockHidden.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeHiddenError)

    const otherVenueItems = [inventoryMergeItem('m1'), inventoryMergeItem('d1', { venueId: 'v2' })]
    const mockOther = createInventoryMergeMockPrisma({ items: otherVenueItems })
    await expect(
      applyInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'x', venueId: 'v1' },
        mockOther.prisma as unknown as ApplyClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeVenueError)
  })
})

describe('previewInventoryItemMerge', () => {
  it('returns the master, duplicates, fields, reference counts, conflicts and fingerprint', async () => {
    const items = [
      inventoryMergeItem('m1', { name: 'MASTER', totalQty: 2, storageNotes: null }),
      inventoryMergeItem('d1', { name: 'DUP', totalQty: 3, storageNotes: 'TOP SHELF' }),
    ]
    const mock = createInventoryMergeMockPrisma({
      items,
      references: {
        recipeLineItem: [{ id: 'rl1', recipeId: 'r1', inventoryItemId: 'd1' }],
        inventoryItemBarcode: [{ id: 'bc1', inventoryItemId: 'd1', code: '123', deletedAt: null }],
      },
    })

    const preview = await previewInventoryItemMerge(
      { masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' },
      mock.prisma as unknown as PreviewClient,
    )

    expect(preview.master).toMatchObject({ id: 'm1', name: 'MASTER' })
    expect(preview.duplicates).toHaveLength(1)
    expect(preview.fingerprint).toBe(
      inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[]),
    )
    const totalQty = preview.fields.find((field) => field.key === 'totalQty')!
    expect(totalQty).toMatchObject({
      sourceId: '__SUM__',
      value: 5,
      sumValue: 5,
      defaultRule: 'SUM',
    })
    const notes = preview.fields.find((field) => field.key === 'storageNotes')!
    expect(notes).toMatchObject({
      sourceId: 'd1',
      value: 'TOP SHELF',
      autoFilled: true,
    })
    expect(preview.referenceCounts.byTable).toMatchObject({
      recipeLineItem: 1,
      inventoryItemBarcode: 1,
    })
    expect(preview.referenceCounts.perDuplicate.d1.recipeLineItem).toBe(1)
  })

  it('rejects hidden, missing and foreign-venue previews', async () => {
    const hidden = createInventoryMergeMockPrisma({
      items: [
        inventoryMergeItem('m1'),
        inventoryMergeItem('d1', { deletedAt: new Date('2027-01-02') }),
      ],
    })
    await expect(
      previewInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' },
        hidden.prisma as unknown as PreviewClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeHiddenError)

    const missing = createInventoryMergeMockPrisma({ items: [inventoryMergeItem('m1')] })
    await expect(
      previewInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['gone'], venueId: 'v1' },
        missing.prisma as unknown as PreviewClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeNotFoundError)

    const foreign = createInventoryMergeMockPrisma({
      items: [inventoryMergeItem('m1', { venueId: 'v2' }), inventoryMergeItem('d1', { venueId: 'v2' })],
    })
    await expect(
      previewInventoryItemMerge(
        { masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' },
        foreign.prisma as unknown as PreviewClient,
      ),
    ).rejects.toBeInstanceOf(InventoryMergeVenueError)
  })
})
