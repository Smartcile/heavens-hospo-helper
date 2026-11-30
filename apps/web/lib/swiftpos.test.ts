import { describe, it, expect } from 'vitest'
import {
  findDuplicateSwiftPosCodes,
  isSalesDateKey,
  matchSalesToItems,
  parseSalesReport,
  salesDateRangeError,
  type MatchableItem,
} from './swiftpos'

describe('parseSalesReport', () => {
  it('reads the { rows } shape (camelCase)', () => {
    const rows = parseSalesReport({
      groupBy: 'product',
      rows: [
        { key: 'TAP ASAHI', label: 'Asahi', qty: 12, gross: 168, net: 146.09 },
        { key: 'BTL HEINEKEN', label: 'Heineken', qty: 3, gross: 30, net: 26.09 },
      ],
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({ inventoryCode: 'TAP ASAHI', label: 'Asahi', qty: 12, gross: 168, net: 146.09 })
  })

  it('reads PascalCase and a bare rows array, and coerces numeric strings', () => {
    const rows = parseSalesReport([{ Key: 'X', Label: 'X', Qty: '2.5', Gross: '10', Net: '8.7' }])
    expect(rows[0]).toEqual({ inventoryCode: 'X', label: 'X', qty: 2.5, gross: 10, net: 8.7 })
  })

  it('drops rows with no product code and tolerates junk', () => {
    expect(parseSalesReport({ rows: [{ label: 'no code' }, null, 'nope'] })).toEqual([])
    expect(parseSalesReport(null)).toEqual([])
  })
})

describe('matchSalesToItems', () => {
  const ITEMS: MatchableItem[] = [
    { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'Tap Asahi' },
    { id: 'm2', name: 'HEINEKEN', swiftPosId: 'Btl Heineken' },
    { id: 'm3', name: 'NO CODE', swiftPosId: null },
  ]

  it('matches case-insensitively by code and reports unmatched sales', () => {
    const sales = parseSalesReport({
      rows: [
        { key: 'TAP ASAHI', qty: 12, gross: 168 },
        { key: 'BTL HEINEKEN', qty: 3, gross: 30 },
        { key: 'SOMETHING ELSE', qty: 5, gross: 40 },
      ],
    })
    const m = matchSalesToItems(sales, ITEMS)
    expect(m.matched.map((s) => [s.inventoryCode, s.itemName])).toEqual([
      ['TAP ASAHI', 'ASAHI TAP'],
      ['BTL HEINEKEN', 'HEINEKEN'],
    ])
    expect(m.unmatched.map((s) => s.inventoryCode)).toEqual(['SOMETHING ELSE'])
    expect(m.totalQty).toBe(20)
    expect(m.matchedQty).toBe(15)
  })

  it('leaves every sale unmatched when no products carry a code', () => {
    const m = matchSalesToItems([{ inventoryCode: 'X', label: '', qty: 1, gross: 0, net: 0 }], ITEMS)
    expect(m.matched).toHaveLength(0)
    expect(m.unmatched).toHaveLength(1)
    expect(m.ambiguous).toHaveLength(0)
    expect(m.duplicates).toEqual([])
  })

  it('reports a duplicated code instead of silently picking one product', () => {
    const items: MatchableItem[] = [
      { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'TAP ASAHI' },
      { id: 'm2', name: 'ASAHI JUG', swiftPosId: 'tap asahi' },
      { id: 'm3', name: 'HEINEKEN', swiftPosId: 'BTL HEINEKEN' },
    ]
    const sales = parseSalesReport({
      rows: [
        { key: 'TAP ASAHI', qty: 4, gross: 40 },
        { key: 'BTL HEINEKEN', qty: 2, gross: 20 },
      ],
    })

    const m = matchSalesToItems(sales, items)
    expect(m.matched.map((s) => s.itemName)).toEqual(['HEINEKEN'])
    expect(m.matchedQty).toBe(2)
    expect(m.ambiguous).toHaveLength(1)
    expect(m.ambiguous[0].candidates.map((c) => c.name)).toEqual(['ASAHI TAP', 'ASAHI JUG'])
    expect(m.duplicates).toEqual([
      {
        code: 'TAP ASAHI',
        items: [
          { id: 'm1', name: 'ASAHI TAP' },
          { id: 'm2', name: 'ASAHI JUG' },
        ],
      },
    ])
  })
})

describe('findDuplicateSwiftPosCodes', () => {
  it('ignores blank codes and groups case-insensitively', () => {
    const duplicates = findDuplicateSwiftPosCodes([
      { id: 'a', name: 'A', swiftPosId: 'Code 1' },
      { id: 'b', name: 'B', swiftPosId: 'code 1' },
      { id: 'c', name: 'C', swiftPosId: '  ' },
      { id: 'd', name: 'D', swiftPosId: null },
    ])
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0].items.map((i) => i.id)).toEqual(['a', 'b'])
  })
})

describe('sales date range', () => {
  it('accepts real YYYY-MM-DD dates', () => {
    expect(isSalesDateKey('2026-11-30')).toBe(true)
    expect(isSalesDateKey('2026-02-29')).toBe(false) // not a leap year
    expect(isSalesDateKey('2026-13-01')).toBe(false)
    expect(isSalesDateKey('30-11-2026')).toBe(false)
    expect(isSalesDateKey('2026-1-1')).toBe(false)
  })

  it('returns a plain 400 message for a bad range', () => {
    expect(salesDateRangeError('nope', '2026-11-30')).toBe('FROM MUST BE A YYYY-MM-DD DATE')
    expect(salesDateRangeError('2026-11-30', 'nope')).toBe('TO MUST BE A YYYY-MM-DD DATE')
    expect(salesDateRangeError('2026-11-30', '2026-11-01')).toBe('FROM MUST NOT BE AFTER TO')
    expect(salesDateRangeError('2026-11-01', '2026-11-30')).toBeNull()
    expect(salesDateRangeError('2026-11-30', '2026-11-30')).toBeNull()
  })
})
