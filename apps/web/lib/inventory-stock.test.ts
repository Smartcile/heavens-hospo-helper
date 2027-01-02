import { describe, expect, it } from 'vitest'
import { resolveOnHand } from './inventory-stock'

describe('resolveOnHand (#704)', () => {
  it('uses the live ledger balance when present', () => {
    expect(
      resolveOnHand({
        totalQty: 10,
        unit: 'KG',
        stockBalance: { qty: 7.5, unit: 'KG', deletedAt: null },
      }),
    ).toEqual({ qty: 7.5, unit: 'KG' })
  })

  it('keeps the balance unit when set and falls back to the item unit otherwise', () => {
    expect(
      resolveOnHand({
        totalQty: 0,
        unit: 'EA',
        stockBalance: { qty: 4, unit: 'L', deletedAt: null },
      }),
    ).toEqual({ qty: 4, unit: 'L' })
    expect(
      resolveOnHand({
        totalQty: 0,
        unit: 'EA',
        stockBalance: { qty: 4, unit: null, deletedAt: null },
      }),
    ).toEqual({ qty: 4, unit: 'EA' })
  })

  it('ignores a soft-deleted balance and falls back to totalQty', () => {
    expect(
      resolveOnHand({
        totalQty: 12,
        unit: 'EA',
        stockBalance: { qty: 99, unit: 'EA', deletedAt: new Date() },
      }),
    ).toEqual({ qty: 12, unit: 'EA' })
  })

  it('falls back to totalQty when there is no balance row', () => {
    expect(resolveOnHand({ totalQty: 24, unit: 'EA', stockBalance: null })).toEqual({
      qty: 24,
      unit: 'EA',
    })
    expect(resolveOnHand({ totalQty: 3, unit: 'KG' })).toEqual({ qty: 3, unit: 'KG' })
  })

  it('defaults a missing or non-finite quantity to 0', () => {
    expect(resolveOnHand({ totalQty: null, unit: 'EA' })).toEqual({ qty: 0, unit: 'EA' })
    expect(
      resolveOnHand({
        totalQty: 5,
        unit: 'EA',
        stockBalance: { qty: Number.NaN, unit: 'EA', deletedAt: null },
      }),
    ).toEqual({ qty: 5, unit: 'EA' })
    expect(resolveOnHand(null)).toEqual({ qty: 0, unit: '' })
  })
})
