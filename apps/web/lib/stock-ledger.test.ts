import { describe, expect, it } from 'vitest'
import {
  aggregateQuantities,
  buildPostingKey,
  canonicalUnit,
  formatStockQty,
  hasDensityBridge,
  isStockPostingSource,
  manualPostingKey,
  openingBalanceQty,
  orderDayPostingKey,
  orderPostingKey,
  receiptPostingKey,
  reversalPostingKey,
  roundQty,
  signedMovementQty,
  STOCK_POSTING_SOURCES,
  stockPreviewTotals,
  stocktakePostingKey,
  swiftPosSalesPostingKey,
  wastePostingKey,
  type StockPreviewLine,
} from './stock-ledger'

describe('canonicalUnit — the same rule explodeRecipe uses', () => {
  it('reports GRAMS when the item has a density bridge', () => {
    expect(canonicalUnit({ densityGramsPerMl: 0.5 })).toBe('G')
    expect(canonicalUnit({ weightPerUnitGrams: 50 })).toBe('G')
  })

  it('reports the counting unit base for VOLUME / MASS', () => {
    expect(canonicalUnit({ countingKind: 'VOLUME' })).toBe('ML')
    expect(canonicalUnit({ countingKind: 'MASS' })).toBe('G')
  })

  it('keeps the item unit for COUNT, uppercased', () => {
    expect(canonicalUnit({ countingKind: 'COUNT', unit: 'case' })).toBe('CASE')
    expect(canonicalUnit({ countingKind: 'COUNT', unit: null })).toBe('EA')
  })

  it('falls back to the item unit, then BASE, when the counting kind is unknown', () => {
    expect(canonicalUnit({ unit: 'ea' })).toBe('EA')
    expect(canonicalUnit({ unit: null })).toBe('BASE')
    expect(canonicalUnit(null)).toBe('BASE')
  })

  it('treats a zero density / unit weight as no bridge', () => {
    expect(hasDensityBridge({ densityGramsPerMl: null, weightPerUnitGrams: null })).toBe(false)
    expect(canonicalUnit({ countingKind: 'COUNT', unit: 'EA', weightPerUnitGrams: null })).toBe('EA')
  })
})

describe('openingBalanceQty — totalQty converted into the canonical unit', () => {
  it('keeps base units for an item with no bridge', () => {
    expect(
      openingBalanceQty({ totalQty: 10, unit: 'EA', countingKind: 'COUNT', countingRatio: 1 }),
    ).toEqual({ qty: 10, unit: 'EA', known: true })
  })

  it('converts a MASS counting unit into grams through its ratio', () => {
    expect(
      openingBalanceQty({ totalQty: 2, unit: 'KG', countingKind: 'MASS', countingRatio: 1000 }),
    ).toEqual({ qty: 2000, unit: 'G', known: true })
  })

  it('converts a VOLUME counting unit into grams through the density', () => {
    expect(
      openingBalanceQty({
        totalQty: 2,
        unit: 'L',
        countingKind: 'VOLUME',
        countingRatio: 1000,
        densityGramsPerMl: 1.2,
      }),
    ).toEqual({ qty: 2400, unit: 'G', known: true })
  })

  it('converts a COUNT counting unit into grams through the unit weight', () => {
    expect(
      openingBalanceQty({
        totalQty: 10,
        unit: 'EA',
        countingKind: 'COUNT',
        countingRatio: 1,
        weightPerUnitGrams: 50,
      }),
    ).toEqual({ qty: 500, unit: 'G', known: true })
  })

  it('bridges a count with no counting UOM through the unit weight', () => {
    expect(openingBalanceQty({ totalQty: 5, unit: 'EA', weightPerUnitGrams: 50 })).toEqual({
      qty: 250,
      unit: 'G',
      known: true,
    })
  })

  it('reports an UNKNOWN opening balance for a density-only item with no counting UOM', () => {
    expect(openingBalanceQty({ totalQty: 5, unit: 'EA', densityGramsPerMl: 0.5 })).toEqual({
      qty: 0,
      unit: 'G',
      known: false,
    })
  })
})

describe('formatStockQty', () => {
  it('scales grams and millilitres for display', () => {
    expect(formatStockQty(850, 'G')).toBe('850 G')
    expect(formatStockQty(1250, 'G')).toBe('1.25 KG')
    expect(formatStockQty(350, 'ML')).toBe('350 ML')
    expect(formatStockQty(1500, 'ML')).toBe('1.5 L')
  })

  it('keeps the sign and the unit for counts / base quantities', () => {
    expect(formatStockQty(-2, 'EA')).toBe('-2 EA')
    expect(formatStockQty(3, '')).toBe('3 BASE')
    expect(formatStockQty(0, 'G')).toBe('0 G')
  })
})

describe('movement sign', () => {
  it('always deducts for ORDER / SWIFTPOS_SALES / WASTE', () => {
    expect(signedMovementQty('ORDER', 2)).toBe(-2)
    expect(signedMovementQty('ORDER', -2)).toBe(-2)
    expect(signedMovementQty('SWIFTPOS_SALES', 4)).toBe(-4)
    expect(signedMovementQty('WASTE', 1.5)).toBe(-1.5)
  })

  it('always credits for RECEIPT', () => {
    expect(signedMovementQty('RECEIPT', 12)).toBe(12)
    expect(signedMovementQty('RECEIPT', -12)).toBe(12)
  })

  it('keeps an explicit source signed unless a direction is given', () => {
    expect(signedMovementQty('STOCKTAKE', -4)).toBe(-4)
    expect(signedMovementQty('STOCKTAKE', 4)).toBe(4)
    expect(signedMovementQty('STOCKTAKE', 4, -1)).toBe(-4)
    expect(signedMovementQty('REVERSAL', 300, 1)).toBe(300)
  })

  it('is total — non-finite input becomes zero', () => {
    expect(signedMovementQty('ORDER', Number.NaN)).toBe(0)
    expect(roundQty(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('aggregateQuantities', () => {
  it('sums duplicate items and drops zero / blank / non-finite lines', () => {
    const merged = aggregateQuantities([
      { inventoryItemId: 'i1', qty: 100 },
      { inventoryItemId: 'i1', qty: 50 },
      { inventoryItemId: 'i2', qty: 0 },
      { inventoryItemId: '', qty: 5 },
      { inventoryItemId: 'i3', qty: Number.NaN },
      { inventoryItemId: 'i4', qty: 3 },
      { inventoryItemId: 'i4', qty: -3 },
    ])
    expect([...merged.entries()]).toEqual([['i1', 150]])
  })

  it('rounds float noise to three decimals', () => {
    const merged = aggregateQuantities([
      { inventoryItemId: 'i1', qty: 0.1 },
      { inventoryItemId: 'i1', qty: 0.2 },
    ])
    expect(merged.get('i1')).toBe(0.3)
  })
})

describe('idempotency keys', () => {
  it('namespaces by venue + source + reference', () => {
    expect(orderPostingKey('v1', 'o1')).toBe('stock:v1:ORDER:o1')
    expect(orderDayPostingKey('v1', '2026-12-15')).toBe('stock:v1:ORDER:DAY:2026-12-15')
    expect(swiftPosSalesPostingKey('v1', '2026-12-01', '2026-12-02')).toBe(
      'stock:v1:SWIFTPOS_SALES:2026-12-01..2026-12-02',
    )
    expect(stocktakePostingKey('v1', 's1')).toBe('stock:v1:STOCKTAKE:s1')
    expect(receiptPostingKey('v1', 'po1')).toBe('stock:v1:RECEIPT:po1')
    expect(wastePostingKey('v1', 'w1')).toBe('stock:v1:WASTE:w1')
    expect(manualPostingKey('v1', 'adj-7')).toBe('stock:v1:MANUAL:adj-7')
    expect(reversalPostingKey('v1', 'p1')).toBe('stock:v1:REVERSAL:p1')
  })

  it('is deterministic and falls back to ALL when there is no reference', () => {
    expect(buildPostingKey('ORDER', 'v1', null)).toBe('stock:v1:ORDER:ALL')
    expect(buildPostingKey('ORDER', 'v1', '  ')).toBe('stock:v1:ORDER:ALL')
    expect(buildPostingKey('ORDER', 'v1', 'o1')).toBe(buildPostingKey('ORDER', 'v1', 'o1'))
  })

  it('collapses whitespace so the same record cannot produce two keys', () => {
    expect(buildPostingKey('MANUAL', 'v1', '  A  B  ')).toBe('stock:v1:MANUAL:A_B')
  })

  it('separates venues and sources', () => {
    expect(orderPostingKey('v1', 'o1')).not.toBe(orderPostingKey('v2', 'o1'))
    expect(orderPostingKey('v1', 'x')).not.toBe(stocktakePostingKey('v1', 'x'))
  })
})

describe('preview totals', () => {
  const line = (id: string, after: number): StockPreviewLine => ({
    inventoryItemId: id,
    name: id.toUpperCase(),
    unit: 'G',
    requiredQty: 1,
    movementQty: -1,
    onHandQty: after + 1,
    balanceSource: 'LEDGER',
    balanceAfter: after,
  })

  it('counts distinct items and the ones that would go negative', () => {
    const totals = stockPreviewTotals([line('i1', 10), line('i2', -5)])
    expect(totals).toEqual({ lines: 2, items: 2, negative: 1 })
  })

  it('counts an item once even if it somehow appears twice', () => {
    expect(stockPreviewTotals([line('i1', 1), line('i1', 2)])).toEqual({
      lines: 2,
      items: 1,
      negative: 0,
    })
  })
})

describe('source guard', () => {
  it('knows every posting source and rejects anything else', () => {
    for (const source of STOCK_POSTING_SOURCES) expect(isStockPostingSource(source)).toBe(true)
    expect([...STOCK_POSTING_SOURCES]).toEqual([
      'ORDER',
      'SWIFTPOS_SALES',
      'STOCKTAKE',
      'RECEIPT',
      'WASTE',
      'MANUAL',
      'REVERSAL',
    ])
    expect(isStockPostingSource('order')).toBe(false)
    expect(isStockPostingSource(null)).toBe(false)
  })
})
