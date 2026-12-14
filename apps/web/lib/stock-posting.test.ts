import { describe, expect, it } from 'vitest'
import {
  balanceSnapshotFor,
  buildStockPreview,
  countTruncationWarning,
  deductedQty,
  furnitureWarning,
  isFurnitureItem,
  missingOpeningBalanceWarning,
  negativeStockWarning,
  productStockScope,
  resolveProductBasis,
  sharedProductWarning,
  stocktakeDelta,
  unresolvedRecipeWarning,
} from './stock-posting'
import { orderDayPostingKey, type StockWarning } from './stock-ledger'

const GRAM_ITEM = {
  unit: 'EA',
  weightPerUnitGrams: 50,
  countingKind: 'COUNT',
  countingRatio: 1,
}

describe('productStockScope', () => {
  it('is LOCAL when the product belongs to the selling venue', () => {
    expect(productStockScope({ productVenueId: 'v1', sellingVenueId: 'v1' })).toBe('LOCAL')
  })

  it('is SHARED when the product belongs to another venue (or has no owner)', () => {
    expect(productStockScope({ productVenueId: 'v2', sellingVenueId: 'v1' })).toBe('SHARED')
    expect(productStockScope({ productVenueId: null, sellingVenueId: 'v1' })).toBe('LOCAL')
  })
})

describe('resolveProductBasis', () => {
  it('uses the product recipe when there is one', () => {
    expect(resolveProductBasis({ recipeId: 'r1', serves: [] })).toEqual({
      kind: 'RECIPE',
      recipeId: 'r1',
    })
  })

  it('falls back to a SINGLE stock serve for a recipe-less product', () => {
    const serve = { inventoryItemId: 'i1', qty: 2 }
    expect(resolveProductBasis({ recipeId: null, serves: [serve] })).toEqual({
      kind: 'SINGLE_SERVE',
      serve,
    })
  })

  it('never guesses between several serves', () => {
    const basis = resolveProductBasis({
      recipeId: null,
      serves: [{ inventoryItemId: 'i1' }, { inventoryItemId: 'i2' }],
    })
    expect(basis.kind).toBe('UNRESOLVED')
    if (basis.kind === 'UNRESOLVED') expect(basis.reason).toMatch(/NEVER GUESSED/)
  })

  it('reports a product with nothing to deduct', () => {
    const basis = resolveProductBasis({ recipeId: null, serves: [] })
    expect(basis.kind).toBe('UNRESOLVED')
    if (basis.kind === 'UNRESOLVED') expect(basis.reason).toMatch(/NOTHING TO DEDUCT/)
  })

  it('ignores an empty serve (no target) when counting usable serves', () => {
    expect(
      resolveProductBasis({ recipeId: null, serves: [{}, { inventoryItemId: 'i1' }] }).kind,
    ).toBe('SINGLE_SERVE')
  })
})

describe('stocktakeDelta', () => {
  it('is counted − on hand, zero when unchanged', () => {
    expect(stocktakeDelta(8, 10)).toBe(-2)
    expect(stocktakeDelta(12, 10)).toBe(2)
    expect(stocktakeDelta(10, 10)).toBe(0)
  })
})

describe('isFurnitureItem', () => {
  it('is true only for a furniture snapshot', () => {
    expect(isFurnitureItem({ furnitureType: 'TABLE' })).toBe(true)
    expect(isFurnitureItem({ furnitureType: null })).toBe(false)
    expect(isFurnitureItem(null)).toBe(false)
  })
})

describe('balanceSnapshotFor — ledger first, totalQty fallback', () => {
  it('uses the ledger cache when a row exists', () => {
    expect(balanceSnapshotFor(GRAM_ITEM, { qty: 500, unit: 'G' })).toEqual({
      qty: 500,
      unit: 'G',
      source: 'LEDGER',
      known: true,
    })
  })

  it('converts totalQty into the canonical unit when there is no ledger row', () => {
    expect(balanceSnapshotFor({ ...GRAM_ITEM, totalQty: 10 })).toEqual({
      qty: 500,
      unit: 'G',
      source: 'OPENING_TOTAL_QTY',
      known: true,
    })
  })

  it('marks an unconvertible opening balance as unknown', () => {
    expect(balanceSnapshotFor({ unit: 'EA', densityGramsPerMl: 0.5, totalQty: 4 })).toEqual({
      qty: 0,
      unit: 'G',
      source: 'OPENING_TOTAL_QTY',
      known: false,
    })
  })
})

describe('buildStockPreview', () => {
  const baseArgs = {
    source: 'ORDER' as const,
    venueId: 'v1',
    postingKey: orderDayPostingKey('v1', '2026-12-15'),
  }

  it('is flagged read-only and echoes the source, venue and key', () => {
    const preview = buildStockPreview({ ...baseArgs, lines: [] })
    expect(preview.readOnly).toBe(true)
    expect(preview.source).toBe('ORDER')
    expect(preview.venueId).toBe('v1')
    expect(preview.postingKey).toBe('stock:v1:ORDER:DAY:2026-12-15')
    expect(preview.lines).toEqual([])
  })

  it('aggregates duplicate items and deducts against the ledger balance', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [
        { inventoryItemId: 'i1', name: 'FLOUR', qty: 200, item: GRAM_ITEM },
        { inventoryItemId: 'i1', name: 'FLOUR', qty: 100, item: GRAM_ITEM },
      ],
      balances: new Map([['i1', { qty: 1000, unit: 'G', source: 'LEDGER' as const }]]),
    })

    expect(preview.lines).toHaveLength(1)
    expect(preview.lines[0]).toMatchObject({
      inventoryItemId: 'i1',
      name: 'FLOUR',
      unit: 'G',
      requiredQty: 300,
      movementQty: -300,
      onHandQty: 1000,
      balanceSource: 'LEDGER',
      balanceAfter: 700,
    })
    expect(preview.totals).toEqual({ lines: 1, items: 1, negative: 0 })
  })

  it('falls back to the totalQty opening baseline and reports it per line', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [{ inventoryItemId: 'i1', name: 'EGGS', qty: 100, item: GRAM_ITEM }],
      balances: new Map([
        ['i1', { qty: 500, unit: 'G', source: 'OPENING_TOTAL_QTY' as const, known: true }],
      ]),
    })
    expect(preview.lines[0]).toMatchObject({
      onHandQty: 500,
      balanceSource: 'OPENING_TOTAL_QTY',
      balanceAfter: 400,
    })
  })

  it('never deducts furniture — the line is skipped and warned', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [
        {
          inventoryItemId: 't1',
          name: 'ROUND TABLE 12',
          qty: 2,
          item: { furnitureType: 'TABLE', unit: 'EA', countingKind: 'COUNT' },
          ref: 'M-0001',
        },
      ],
    })
    expect(preview.lines).toEqual([])
    expect(preview.warnings).toHaveLength(1)
    expect(preview.warnings[0]).toMatchObject({ kind: 'FURNITURE', ref: 'M-0001' })
  })

  it('warns (never clamps) when the balance would go negative', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [{ inventoryItemId: 'i1', name: 'FLOUR', qty: 200, item: GRAM_ITEM }],
      balances: new Map([['i1', { qty: 50, unit: 'G', source: 'LEDGER' as const }]]),
    })
    expect(preview.lines[0].balanceAfter).toBe(-150)
    expect(preview.totals.negative).toBe(1)
    expect(preview.warnings.some((w) => w.kind === 'NEGATIVE_STOCK')).toBe(true)
  })

  it('warns when the opening balance could not be resolved', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [{ inventoryItemId: 'i1', name: 'FLOUR', qty: 100, item: GRAM_ITEM }],
      balances: new Map([
        ['i1', { qty: 0, unit: 'G', source: 'OPENING_TOTAL_QTY' as const, known: false }],
      ]),
    })
    expect(preview.warnings.some((w) => w.kind === 'MISSING_OPENING_BALANCE')).toBe(true)
  })

  it('uses a per-line direction for an explicit source (stocktake delta)', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      source: 'STOCKTAKE',
      lines: [
        { inventoryItemId: 'i1', name: 'FLOUR', qty: 2, direction: -1, item: GRAM_ITEM },
        { inventoryItemId: 'i2', name: 'SUGAR', qty: 3, direction: 1, item: GRAM_ITEM },
      ],
    })
    const byId = new Map(preview.lines.map((line) => [line.inventoryItemId, line]))
    expect(byId.get('i1')?.movementQty).toBe(-2)
    expect(byId.get('i2')?.movementQty).toBe(3)
  })

  it('keeps the warnings the source already raised', () => {
    const supplied: StockWarning = {
      kind: 'SHARED_PRODUCT',
      message: 'SHARED',
    }
    const preview = buildStockPreview({ ...baseArgs, lines: [], warnings: [supplied] })
    expect(preview.warnings).toEqual([supplied])
  })

  it('exposes the source context (orders scanned)', () => {
    const preview = buildStockPreview({
      ...baseArgs,
      lines: [],
      context: { date: '2026-12-15', orders: 1, ordersScanned: 3 },
    })
    expect(preview.context).toEqual({ date: '2026-12-15', orders: 1, ordersScanned: 3 })
  })
})

describe('warning builders', () => {
  it('name the problem in plain English', () => {
    expect(furnitureWarning('TABLE 12').message).toMatch(/NEVER DEDUCTED/)
    expect(
      sharedProductWarning({ productName: 'WINE', ownerVenueId: 'v2' }).message,
    ).toMatch(/OWNER VENUE/)
    expect(
      unresolvedRecipeWarning({ productName: 'PIE', reason: 'NO RECIPE' }).message,
    ).toContain('PIE')
    expect(
      negativeStockWarning({ name: 'FLOUR', unit: 'G', balanceAfter: -5, inventoryItemId: 'i1' })
        .message,
    ).toMatch(/NEGATIVE/)
    expect(countTruncationWarning('FLOUR').message).toMatch(/WHOLE NUMBER/)
    expect(missingOpeningBalanceWarning('FLOUR').message).toMatch(/UNKNOWN/)
  })
})

describe('deductedQty', () => {
  it('reports the absolute deduction and zero for a credit', () => {
    expect(deductedQty({ movementQty: -300 })).toBe(300)
    expect(deductedQty({ movementQty: 40 })).toBe(0)
  })
})
