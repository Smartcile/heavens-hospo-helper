import { describe, it, expect } from 'vitest'
import {
  SWIFTPOS_SALES_ROW_CAP,
  SWIFTPOS_WIDE_RANGE_DAYS,
  findDuplicateSwiftPosCodes,
  isSalesDateKey,
  matchSalesToItems,
  parseClerkSalesReport,
  parseSalesReport,
  parseSalesReportEnvelope,
  salesDateRangeError,
  salesRangeDays,
  salesRangeWarning,
  type MatchableItem,
} from './swiftpos'

describe('parseSalesReportEnvelope', () => {
  const row = (key: string) => ({ key, qty: 1 })
  const page = (n: number) => Array.from({ length: n }, (_, i) => row(`P${i}`))

  it('returns a declared flag as-is — false on a full page is still whole', () => {
    expect(parseSalesReportEnvelope({ rows: page(10), truncated: true }).truncated).toBe(true)
    expect(parseSalesReportEnvelope({ rows: page(10), Truncated: 'true' }).truncated).toBe(true)
    // An explicit `false` wins even at exactly the vendor cap.
    expect(
      parseSalesReportEnvelope({ rows: page(SWIFTPOS_SALES_ROW_CAP), truncated: false }).truncated,
    ).toBe(false)
    expect(
      parseSalesReportEnvelope({ rows: page(SWIFTPOS_SALES_ROW_CAP), Truncated: 'false' }).truncated,
    ).toBe(false)
  })

  it('infers truncation from the raw page only when the flag is absent', () => {
    expect(parseSalesReportEnvelope({ rows: page(SWIFTPOS_SALES_ROW_CAP) }).truncated).toBe(true)
    expect(parseSalesReportEnvelope({ rows: page(SWIFTPOS_SALES_ROW_CAP - 1) }).truncated).toBe(false)
    expect(parseSalesReportEnvelope({ rows: page(10) })).toEqual({
      rows: page(10).map((r) => ({ inventoryCode: r.key, label: '', qty: 1, gross: 0, net: 0 })),
      truncated: false,
    })
    // The raw page counts, so an unkeyed row cannot hide a capped response.
    expect(
      parseSalesReportEnvelope({ rows: [...page(SWIFTPOS_SALES_ROW_CAP - 1), { qty: 1 }] }).truncated,
    ).toBe(true)
  })

  it('tolerates a bare array and junk', () => {
    expect(parseSalesReportEnvelope([row('A')])).toMatchObject({ truncated: false })
    expect(parseSalesReportEnvelope(null)).toEqual({ rows: [], truncated: false })
  })
})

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

  it('passes through additive parent/instruction fields only when present (#667)', () => {
    const rows = parseSalesReport([
      {
        key: 'PLU CHEESE',
        qty: 1,
        Instruction: true,
        ParentInventoryCode: 'BURGER',
        ParentLineCounter: '3',
      },
    ])
    expect(rows[0]).toEqual({
      inventoryCode: 'PLU CHEESE',
      label: '',
      qty: 1,
      gross: 0,
      net: 0,
      instruction: true,
      parentInventoryCode: 'BURGER',
      parentLineCounter: 3,
    })
    const plain = parseSalesReport([{ key: 'X' }])[0]
    expect(plain).not.toHaveProperty('instruction')
    expect(plain).not.toHaveProperty('parentInventoryCode')
    expect(plain).not.toHaveProperty('parentLineCounter')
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

  it('matches a sale code against a serve swiftPosId and carries the serve id (#666)', () => {
    const items: MatchableItem[] = [
      {
        id: 'w1',
        name: 'FICKLE MISTRESS',
        swiftPosId: 'WINE',
        serves: [
          { id: 's-glass', label: 'GLASS', swiftPosId: 'WINE GLASS' },
          { id: 's-bottle', label: 'BOTTLE', swiftPosId: 'WINE BOTTLE' },
        ],
      },
    ]
    const sales = parseSalesReport({
      rows: [
        { key: 'WINE BOTTLE', qty: 2, gross: 90 },
        { key: 'WINE', qty: 1, gross: 40 },
      ],
    })

    const m = matchSalesToItems(sales, items)
    expect(m.matched).toEqual([
      {
        ...sales[0],
        itemId: 'w1',
        itemName: 'FICKLE MISTRESS',
        serveId: 's-bottle',
        serveLabel: 'BOTTLE',
      },
      {
        ...sales[1],
        itemId: 'w1',
        itemName: 'FICKLE MISTRESS',
        serveId: null,
        serveLabel: null,
      },
    ])
    expect(m.ambiguous).toEqual([])
    expect(m.unmatched).toEqual([])
    expect(m.matchedQty).toBe(3)
  })

  it('keeps a code shared by a product and a serve ambiguous and reports both (#666)', () => {
    const items: MatchableItem[] = [
      { id: 'm1', name: 'ASAHI', swiftPosId: 'DUP' },
      {
        id: 'm2',
        name: 'WINE',
        swiftPosId: null,
        serves: [{ id: 's1', label: 'GLASS', swiftPosId: 'dup' }],
      },
    ]
    const m = matchSalesToItems(
      [{ inventoryCode: 'DUP', label: '', qty: 2, gross: 0, net: 0 }],
      items,
    )
    expect(m.matched).toEqual([])
    expect(m.unmatched).toEqual([])
    expect(m.ambiguous).toHaveLength(1)
    expect(m.ambiguous[0].candidates).toEqual([
      { id: 'm1', name: 'ASAHI' },
      { id: 'm2', name: 'WINE', serveId: 's1', serveLabel: 'GLASS' },
    ])
    expect(m.duplicates).toEqual([
      {
        code: 'DUP',
        items: [
          { id: 'm1', name: 'ASAHI' },
          { id: 'm2', name: 'WINE', serveId: 's1', serveLabel: 'GLASS' },
        ],
      },
    ])
  })

  it('keeps two serves with the same code ambiguous (#666)', () => {
    const items: MatchableItem[] = [
      {
        id: 'w1',
        name: 'WINE',
        swiftPosId: null,
        serves: [
          { id: 's1', label: 'GLASS', swiftPosId: 'SAME' },
          { id: 's2', label: 'CARAFE', swiftPosId: 'same' },
        ],
      },
    ]
    const m = matchSalesToItems(
      [{ inventoryCode: 'SAME', label: '', qty: 1, gross: 0, net: 0 }],
      items,
    )
    expect(m.matched).toEqual([])
    expect(m.ambiguous[0].candidates).toEqual([
      { id: 'w1', name: 'WINE', serveId: 's1', serveLabel: 'GLASS' },
      { id: 'w1', name: 'WINE', serveId: 's2', serveLabel: 'CARAFE' },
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

  it('includes serve codes across products and serves (#666)', () => {
    const duplicates = findDuplicateSwiftPosCodes([
      {
        id: 'm1',
        name: 'A',
        swiftPosId: null,
        serves: [{ id: 's1', label: 'GLASS', swiftPosId: 'Code 1' }],
      },
      { id: 'm2', name: 'B', swiftPosId: 'code 1' },
    ])
    expect(duplicates).toEqual([
      {
        code: 'Code 1',
        items: [
          { id: 'm1', name: 'A', serveId: 's1', serveLabel: 'GLASS' },
          { id: 'm2', name: 'B' },
        ],
      },
    ])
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

  it('counts inclusive days and ignores an invalid range', () => {
    expect(salesRangeDays('2026-11-01', '2026-11-01')).toBe(1)
    expect(salesRangeDays('2026-11-01', '2026-11-30')).toBe(30)
    expect(salesRangeDays('2026-11-30', '2026-11-01')).toBe(0)
    expect(salesRangeDays('nope', '2026-11-01')).toBe(0)
  })

  it(`warns on a range wider than ${SWIFTPOS_WIDE_RANGE_DAYS} days`, () => {
    expect(salesRangeWarning('2026-11-01', '2026-12-01')).toBeNull() // 31 days
    const warning = salesRangeWarning('2026-11-01', '2026-12-02') // 32 days
    expect(warning).toContain('WIDE RANGE — 32 DAYS')
    expect(warning).toContain('1,000 ROWS')
    expect(salesRangeWarning('2026-12-02', '2026-11-01')).toBeNull()
  })
})

describe('parseClerkSalesReport', () => {
  it('reads camelCase rows, totals and truncation', () => {
    const report = parseClerkSalesReport({
      groupBy: 'clerk',
      rows: [
        { key: '1', label: 'Jane Doe', gross: 168, net: 146.09, receipts: 12 },
        { key: 2, label: 'Bob Smith', gross: '30.5', net: '26.52', receipts: '3' },
      ],
      totals: { gross: 198.5, net: 172.61, receipts: 15 },
      truncated: true,
    })
    expect(report).toEqual({
      rows: [
        { clerkId: '1', label: 'Jane Doe', gross: 168, net: 146.09, receipts: 12 },
        { clerkId: '2', label: 'Bob Smith', gross: 30.5, net: 26.52, receipts: 3 },
      ],
      totals: { gross: 198.5, net: 172.61, receipts: 15 },
      truncated: true,
    })
  })

  it('tolerates PascalCase and a bare rows array, dropping rows with no clerk key', () => {
    const report = parseClerkSalesReport([
      { Key: '7', Label: 'Jane', Gross: '10', Net: '8.7', Receipts: 1 },
      { Label: 'no key' },
      null,
    ])
    expect(report.rows).toEqual([
      { clerkId: '7', label: 'Jane', gross: 10, net: 8.7, receipts: 1 },
    ])
    expect(report.totals).toBeNull()
    expect(report.truncated).toBe(false)
  })

  it('infers truncation from the raw 1,000-row cap only when the flag is absent', () => {
    const page = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ key: String(i), gross: 1 }))
    expect(parseClerkSalesReport({ rows: page(SWIFTPOS_SALES_ROW_CAP) }).truncated).toBe(true)
    expect(
      parseClerkSalesReport({ rows: page(SWIFTPOS_SALES_ROW_CAP), truncated: false }).truncated,
    ).toBe(false)
    expect(parseClerkSalesReport({ rows: page(10) }).truncated).toBe(false)
    expect(parseClerkSalesReport(null)).toEqual({ rows: [], totals: null, truncated: false })
  })
})
