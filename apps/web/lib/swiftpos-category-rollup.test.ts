import { describe, expect, it } from 'vitest'
import {
  AMBIGUOUS_LEDGER_CATEGORY,
  UNCATEGORISED_LEDGER_CATEGORY,
  UNMATCHED_LEDGER_CATEGORY,
  rollupSalesByLedgerCategory,
} from '@/lib/swiftpos-category-rollup'
import type { AmbiguousSale, MatchedSale, SwiftPosSale } from '@/lib/swiftpos'

function sale(inventoryCode: string, qty: number, gross: number, net: number): SwiftPosSale {
  return { inventoryCode, label: inventoryCode, qty, gross, net }
}

function matched(
  inventoryCode: string,
  itemId: string,
  itemName: string,
  qty: number,
  gross: number,
  net: number,
): MatchedSale {
  return { ...sale(inventoryCode, qty, gross, net), itemId, itemName }
}

function ambiguous(inventoryCode: string, qty: number, gross: number, net: number): AmbiguousSale {
  return {
    sale: sale(inventoryCode, qty, gross, net),
    candidates: [
      { id: 'm1', name: 'ONE' },
      { id: 'm2', name: 'TWO' },
    ],
  }
}

describe('rollupSalesByLedgerCategory', () => {
  it('groups matched sales by ledger category with products, share and totals', () => {
    const rollup = rollupSalesByLedgerCategory(
      [
        matched('BAIT', 'm1', 'BAIT PACK', 4, 40, 34.78),
        matched('WORMS', 'm2', 'WORMS', 2, 20, 17.39),
        matched('FISH', 'm3', 'FISH', 1, 40, 34.78),
      ],
      [],
      [],
      new Map([
        ['m1', 'BAIT'],
        ['m2', 'BAIT'],
        ['m3', null],
      ]),
    )
    expect(rollup.complete).toBe(true)
    expect(rollup.rows).toEqual([
      { ledgerCategory: 'BAIT', qty: 6, gross: 60, net: 52.17, productCount: 2, sharePct: 60 },
      {
        ledgerCategory: UNCATEGORISED_LEDGER_CATEGORY,
        qty: 1,
        gross: 40,
        net: 34.78,
        productCount: 1,
        sharePct: 40,
      },
    ])
    expect(rollup.totals).toEqual({ qty: 7, gross: 100, net: 86.95, productCount: 3 })
  })

  it('reconciles unmatched and ambiguous sales into their own buckets', () => {
    const rollup = rollupSalesByLedgerCategory(
      [matched('BAIT', 'm1', 'BAIT PACK', 3, 30, 26)],
      [sale('MYSTERY', 2, 20, 18), sale('GONE', 1, 5, 4)],
      [ambiguous('DUP', 4, 16, 14)],
      new Map([['m1', 'BAIT']]),
    )
    expect(rollup.rows.map((r) => r.ledgerCategory)).toEqual([
      'BAIT',
      UNMATCHED_LEDGER_CATEGORY,
      AMBIGUOUS_LEDGER_CATEGORY,
    ])
    const byLabel = new Map(rollup.rows.map((r) => [r.ledgerCategory, r]))
    expect(byLabel.get('BAIT')).toMatchObject({ qty: 3, gross: 30, productCount: 1 })
    expect(byLabel.get(UNMATCHED_LEDGER_CATEGORY)).toMatchObject({
      qty: 3,
      gross: 25,
      net: 22,
      productCount: 2,
    })
    expect(byLabel.get(AMBIGUOUS_LEDGER_CATEGORY)).toMatchObject({
      qty: 4,
      gross: 16,
      productCount: 1,
    })
    expect(rollup.rows.reduce((sum, r) => sum + r.gross, 0)).toBe(rollup.totals.gross)
    expect(rollup.rows.reduce((sum, r) => sum + r.qty, 0)).toBe(rollup.totals.qty)
    expect(rollup.totals).toEqual({ qty: 10, gross: 71, net: 62, productCount: 4 })
  })

  it('normalises a category value and orders named categories before buckets', () => {
    const rollup = rollupSalesByLedgerCategory(
      [
        matched('ONE', 'm1', 'ONE', 1, 10, 8.7),
        matched('TWO', 'm2', 'TWO', 1, 10, 8.7),
        matched('THREE', 'm3', 'THREE', 1, 10, 8.7),
      ],
      [sale('UNKNOWN', 1, 10, 8.7)],
      [],
      new Map([
        ['m1', 'retail'],
        ['m2', 'bait'],
        ['m3', '   '],
      ]),
    )
    expect(rollup.rows.map((r) => r.ledgerCategory)).toEqual([
      'BAIT',
      'RETAIL',
      UNCATEGORISED_LEDGER_CATEGORY,
      UNMATCHED_LEDGER_CATEGORY,
    ])
  })

  it('never claims completeness when the report is partial or truncated', () => {
    expect(rollupSalesByLedgerCategory([], [], [], new Map(), { partial: true }).complete).toBe(false)
    expect(rollupSalesByLedgerCategory([], [], [], new Map(), { truncated: true }).complete).toBe(false)
    expect(
      rollupSalesByLedgerCategory([], [], [], new Map(), { partial: false, truncated: false }).complete,
    ).toBe(true)
  })

  it('handles an empty report and a zero gross total', () => {
    expect(rollupSalesByLedgerCategory([], [], [], new Map())).toEqual({
      rows: [],
      totals: { qty: 0, gross: 0, net: 0, productCount: 0 },
      complete: true,
    })
    const zero = rollupSalesByLedgerCategory(
      [matched('FREE', 'm1', 'FREE', 1, 0, 0)],
      [],
      [],
      new Map([['m1', 'BAIT']]),
    )
    expect(zero.rows[0].sharePct).toBe(0)
  })
})
