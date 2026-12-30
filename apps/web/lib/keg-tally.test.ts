import { describe, expect, it } from 'vitest'
import {
  buildKegTally,
  formatKegSize,
  parseOptionalKegSizeLitres,
  type KegTallyItemInput,
} from './keg-tally'

const item = (overrides: Partial<KegTallyItemInput> & { id: string; name: string }): KegTallyItemInput => ({
  unit: 'EA',
  totalQty: 0,
  ...overrides,
})

describe('formatKegSize', () => {
  it('formats whole and decimal litres with a trailing L', () => {
    expect(formatKegSize(50)).toBe('50L')
    expect(formatKegSize(30)).toBe('30L')
    expect(formatKegSize(19.5)).toBe('19.5L')
    expect(formatKegSize(19.456)).toBe('19.46L')
  })
})

describe('parseOptionalKegSizeLitres', () => {
  it('accepts null/blank, positive numbers and numeric strings up to 100', () => {
    expect(parseOptionalKegSizeLitres(null)).toEqual({ ok: true, value: null })
    expect(parseOptionalKegSizeLitres(undefined)).toEqual({ ok: true, value: null })
    expect(parseOptionalKegSizeLitres('  ')).toEqual({ ok: true, value: null })
    expect(parseOptionalKegSizeLitres(50)).toEqual({ ok: true, value: 50 })
    expect(parseOptionalKegSizeLitres('30')).toEqual({ ok: true, value: 30 })
    expect(parseOptionalKegSizeLitres(19.5)).toEqual({ ok: true, value: 19.5 })
    expect(parseOptionalKegSizeLitres('100')).toEqual({ ok: true, value: 100 })
  })

  it('rejects zero, negatives, over 100 and junk', () => {
    for (const bad of [0, -1, 100.1, 101, Infinity, NaN, 'abc', '-5', '0', '1e2', true, {}, []]) {
      const result = parseOptionalKegSizeLitres(bad)
      expect(result.ok).toBe(false)
    }
  })
})

describe('buildKegTally', () => {
  it('groups by size descending and totals each size and the grand total', () => {
    const tally = buildKegTally([
      item({ id: 'i19', name: 'LION 19L', kegSizeLitres: 19, totalQty: 4 }),
      item({ id: 'i50', name: 'ASAHI 50L', kegSizeLitres: 50, totalQty: 12 }),
      item({ id: 'i30', name: 'KEG 30L', kegSizeLitres: 30, totalQty: 2 }),
    ])

    expect(tally.sizes.map((group) => [group.litres, group.label, group.totalQty])).toEqual([
      [50, '50L', 12],
      [30, '30L', 2],
      [19, '19L', 4],
    ])
    expect(tally.grandTotal).toBe(18)
  })

  it('uses a non-deleted StockBalance row over totalQty and falls back to opening balance otherwise', () => {
    const tally = buildKegTally(
      [
        item({ id: 'a', name: 'ASAHI', kegSizeLitres: 50, totalQty: 10 }),
        item({ id: 'b', name: 'LION', kegSizeLitres: 50, totalQty: 5 }),
        item({ id: 'c', name: 'STALE', kegSizeLitres: 50, totalQty: 7 }),
      ],
      [
        { inventoryItemId: 'a', qty: 3, unit: 'EA' },
        { inventoryItemId: 'c', qty: 99, unit: 'EA', deletedAt: new Date('2026-01-01') },
      ],
    )

    const byId = new Map(tally.sizes[0].items.map((entry) => [entry.id, entry]))
    expect(byId.get('a')).toMatchObject({ qty: 3, unit: 'EA' })
    expect(byId.get('b')).toMatchObject({ qty: 5, unit: 'EA' })
    // Deleted balance row is ignored, so the opening baseline (7) is used.
    expect(byId.get('c')).toMatchObject({ qty: 7, unit: 'EA' })
    expect(tally.sizes[0].totalQty).toBe(15)
  })

  it('excludes soft-deleted items, untagged items and invalid sizes', () => {
    const tally = buildKegTally([
      item({ id: 'live', name: 'LIVE KEG', kegSizeLitres: 50, totalQty: 2 }),
      item({ id: 'deleted', name: 'GONE KEG', kegSizeLitres: 50, totalQty: 9, deletedAt: new Date() }),
      item({ id: 'none', name: 'CRATE', kegSizeLitres: null, totalQty: 9 }),
      item({ id: 'zero-size', name: 'BAD', kegSizeLitres: 0, totalQty: 9 }),
    ])

    expect(tally.sizes).toHaveLength(1)
    expect(tally.sizes[0].items.map((entry) => entry.id)).toEqual(['live'])
    expect(tally.grandTotal).toBe(2)
  })

  it('keeps zero-qty kegs in the breakdown without changing totals', () => {
    const tally = buildKegTally([item({ id: 'empty', name: 'EMPTY KEG', kegSizeLitres: 30, totalQty: 0 })])

    expect(tally.sizes).toEqual([
      {
        litres: 30,
        label: '30L',
        totalQty: 0,
        items: [
          {
            id: 'empty',
            name: 'EMPTY KEG',
            brand: null,
            partnerId: null,
            partnerName: null,
            qty: 0,
            unit: 'EA',
          },
        ],
      },
    ])
    expect(tally.grandTotal).toBe(0)
  })

  it('carries brand and partner breakdown sorted deterministically within a size', () => {
    const tally = buildKegTally([
      item({
        id: 'i2',
        name: 'LION DRAUGHT',
        kegSizeLitres: 50,
        kegBrand: 'LION',
        collectionPartnerId: 'p-lion',
        partnerName: 'LION KEGS',
        totalQty: 2,
      }),
      item({
        id: 'i1',
        name: 'ASAHI SUPER DRY',
        kegSizeLitres: 50,
        kegBrand: 'ASAHI',
        collectionPartnerId: 'p-kegstar',
        partnerName: 'KEGSTAR',
        totalQty: 3,
      }),
      item({ id: 'i3', name: 'UNBRANDED', kegSizeLitres: 50, totalQty: 1 }),
    ])

    expect(tally.sizes[0].items.map((entry) => entry.id)).toEqual(['i1', 'i2', 'i3'])
    expect(tally.sizes[0].items[0]).toMatchObject({
      brand: 'ASAHI',
      partnerId: 'p-kegstar',
      partnerName: 'KEGSTAR',
    })
  })

  it('uses the canonical unit label and respects a counting UOM ratio', () => {
    const tally = buildKegTally([
      item({
        id: 'case',
        name: 'KEG CASE',
        unit: 'EA',
        kegSizeLitres: 50,
        totalQty: 2,
        countingKind: 'COUNT',
        countingRatio: 1,
      }),
    ])

    expect(tally.sizes[0].items[0]).toMatchObject({ qty: 2, unit: 'EA' })
  })
})
