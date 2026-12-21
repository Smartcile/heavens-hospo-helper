import { describe, expect, it } from 'vitest'
import {
  isMasterGroupAttributionEcho,
  parseGroupedSales,
  sumGroupedSalesAdjustments,
  sumGroupedSalesRows,
  summariseGroupedSales,
  type SwiftPosGroupedSalesRow,
} from '@/lib/swiftpos-grouped'
import { SWIFTPOS_SALES_ROW_CAP } from '@/lib/swiftpos'

describe('parseGroupedSales', () => {
  it('parses camelCase location rows, totals and flags a matching groupBy', () => {
    const report = parseGroupedSales(
      {
        groupBy: 'location',
        rows: [
          {
            key: '1',
            label: 'MAIN BAR',
            gross: 1200.5,
            net: 1043.91,
            gst: 156.59,
            receipts: 42,
            qty: 88,
            avg: 28.58,
          },
          {
            key: '2',
            label: 'UPSTAIRS',
            gross: 400,
            net: 347.83,
            gst: 52.17,
            receipts: 10,
            qty: 20,
            avg: 40,
          },
        ],
        totals: {
          gross: 1600.5,
          net: 1391.74,
          gst: 208.76,
          receipts: 52,
          qty: 108,
          avg: 30.78,
        },
        truncated: false,
      },
      'location',
    )

    expect(report.groupBy).toBe('location')
    expect(report.groupByMismatch).toBe(false)
    expect(report.truncated).toBe(false)
    expect(report.rows).toHaveLength(2)
    expect(report.rows[0]).toEqual({
      key: '1',
      label: 'MAIN BAR',
      gross: 1200.5,
      net: 1043.91,
      gst: 156.59,
      receipts: 42,
      qty: 88,
      avg: 28.58,
    })
    expect(report.totals).toEqual({
      gross: 1600.5,
      net: 1391.74,
      gst: 208.76,
      receipts: 52,
      qty: 108,
      avg: 30.78,
    })
  })

  it('is tolerant of PascalCase, string numbers, missing/null numbers and malformed rows', () => {
    const report = parseGroupedSales(
      {
        GroupBy: 'LOCATION',
        Rows: [
          {
            Key: 3,
            Label: 'DECK',
            Gross: '250.25',
            Net: null,
            Gst: undefined,
            Receipts: '8',
            Qty: null,
            Avg: '',
          },
          { Label: 'no key' },
          null,
          'nope',
        ],
        Totals: {
          Gross: '250.25',
          Net: null,
          Gst: null,
          Receipts: '8',
          Qty: null,
          Avg: null,
        },
        Truncated: 'false',
      },
      'location',
    )

    expect(report.groupBy).toBe('location')
    expect(report.groupByMismatch).toBe(false)
    expect(report.truncated).toBe(false)
    expect(report.rows).toEqual([
      {
        key: '3',
        label: 'DECK',
        gross: 250.25,
        net: 0,
        gst: 0,
        receipts: 8,
        qty: 0,
        avg: null,
      },
    ])
    expect(report.totals).toEqual({
      gross: 250.25,
      net: 0,
      gst: 0,
      receipts: 8,
      qty: 0,
      avg: null,
    })
  })

  it('flags a missing or mismatched response groupBy (vendor fallback to day)', () => {
    const day = parseGroupedSales({ groupBy: 'day', rows: [] }, 'location')
    expect(day.groupByMismatch).toBe(true)
    expect(day.groupBy).toBe('day')

    const missing = parseGroupedSales({ rows: [] }, 'location')
    expect(missing.groupByMismatch).toBe(true)
    expect(missing.groupBy).toBe('')

    const bare = parseGroupedSales([{ Key: '1', Gross: 10 }], 'location')
    expect(bare.groupByMismatch).toBe(true)
    expect(bare.rows).toHaveLength(1)
  })

  it('treats a declared truncation flag as authoritative and infers the 1,000-row cap', () => {
    const capRows = Array.from({ length: SWIFTPOS_SALES_ROW_CAP }, (_, i) => ({
      key: String(i),
      gross: 1,
    }))
    expect(parseGroupedSales({ groupBy: 'location', rows: capRows }, 'location').truncated).toBe(true)
    expect(
      parseGroupedSales(
        { groupBy: 'location', rows: capRows, truncated: false },
        'location',
      ).truncated,
    ).toBe(false)
    expect(
      parseGroupedSales({ groupBy: 'location', rows: [{ key: '1' }], truncated: true }, 'location')
        .truncated,
    ).toBe(true)
    expect(
      parseGroupedSales({ groupBy: 'location', rows: Array(10).fill({ key: '1' }) }, 'location')
        .truncated,
    ).toBe(false)
  })

  it('parses the additive adjustments block (#84) and tolerates older builds without it', () => {
    const withAdjustments = parseGroupedSales(
      {
        groupBy: 'day',
        rows: [],
        totals: { gross: 100, net: 86.96, gst: 13.04, receipts: 1, qty: 1, avg: 100 },
        adjustments: { gross: 10, net: 8.7, gst: 1.3 },
      },
      'day',
    )
    expect(withAdjustments.adjustments).toEqual({ gross: 10, net: 8.7, gst: 1.3 })

    const pascal = parseGroupedSales(
      { groupBy: 'day', rows: [], Adjustments: { Gross: '0.5', Net: '0.43', Gst: '0.07' } },
      'day',
    )
    expect(pascal.adjustments).toEqual({ gross: 0.5, net: 0.43, gst: 0.07 })

    // An explicit zero residual means headers reconciled exactly — keep it.
    const zero = parseGroupedSales(
      { groupBy: 'day', rows: [], adjustments: { gross: 0, net: 0, gst: 0 } },
      'day',
    )
    expect(zero.adjustments).toEqual({ gross: 0, net: 0, gst: 0 })

    for (const value of [undefined, null, 'nope', [], {}, { gross: null, net: null, gst: null }]) {
      const parsed = parseGroupedSales(
        { groupBy: 'day', rows: [], ...(value !== undefined ? { adjustments: value } : {}) },
        'day',
      )
      expect(parsed.adjustments).toBeNull()
    }
  })

  it('parses the additive attribution echo and leaves it null when absent (#552)', () => {
    expect(
      parseGroupedSales({ groupBy: 'location', rows: [], attribution: 'mastergroup' }, 'location')
        .attribution,
    ).toBe('mastergroup')
    expect(
      parseGroupedSales({ groupBy: 'location', rows: [], Attribution: 'MASTERGROUP' }, 'location')
        .attribution,
    ).toBe('mastergroup')
    expect(parseGroupedSales({ groupBy: 'location', rows: [] }, 'location').attribution).toBeNull()
    expect(isMasterGroupAttributionEcho('mastergroup')).toBe(true)
    expect(isMasterGroupAttributionEcho(' MASTERGROUP ')).toBe(true)
    expect(isMasterGroupAttributionEcho(null)).toBe(false)
    expect(isMasterGroupAttributionEcho('other')).toBe(false)
  })

  it('returns null totals and empty rows for junk input', () => {
    const report = parseGroupedSales(null, 'location')
    expect(report.rows).toEqual([])
    expect(report.totals).toBeNull()
    expect(report.truncated).toBe(false)
    expect(report.groupByMismatch).toBe(true)
  })

  it('treats an empty or non-numeric totals object as absent so row sums are used', () => {
    const base = {
      groupBy: 'location',
      rows: [{ key: '1', gross: 10, net: 8.7, receipts: 2, qty: 2 }],
    }
    const empty = parseGroupedSales({ ...base, totals: {} }, 'location')
    expect(empty.totals).toBeNull()
    const summary = summariseGroupedSales(empty)
    expect(summary.totals.gross).toBe(10)
    expect(summary.totalsSource).toBe('ROWS')

    expect(
      parseGroupedSales(
        { ...base, totals: { Gross: null, Net: '', Avg: 'nope' } },
        'location',
      ).totals,
    ).toBeNull()
  })
})

describe('summariseGroupedSales', () => {
  const rows: SwiftPosGroupedSalesRow[] = [
    { key: '1', label: 'MAIN', gross: 100, net: 86.96, gst: 13.04, receipts: 4, qty: 9, avg: 25 },
    { key: '2', label: 'BAR', gross: 50, net: 43.48, gst: 6.52, receipts: 2, qty: 5, avg: 25 },
  ]

  it('prefers vendor totals when the row page is truncated — capped rows are never summed', () => {
    const summary = summariseGroupedSales({
      rows,
      totals: { gross: 999, net: 868.7, gst: 130.3, receipts: 50, qty: 120, avg: 19.98 },
      truncated: true,
    })
    expect(summary.totals.gross).toBe(999)
    expect(summary.totals.receipts).toBe(50)
    expect(summary.totalsSource).toBe('VENDOR')
    expect(summary.partial).toBe(false)
    expect(summary.complete).toBe(false)
  })

  it('sums rows when the vendor omitted totals, and marks a truncated page partial', () => {
    const untruncated = summariseGroupedSales({ rows, totals: null, truncated: false })
    expect(untruncated.totals).toEqual({
      gross: 150,
      net: 130.44,
      gst: 19.56,
      receipts: 6,
      qty: 14,
      avg: 25,
    })
    expect(untruncated.totalsSource).toBe('ROWS')
    expect(untruncated.partial).toBe(false)
    expect(untruncated.complete).toBe(true)

    const truncated = summariseGroupedSales({ rows, totals: null, truncated: true })
    expect(truncated.totals.gross).toBe(150)
    expect(truncated.totalsSource).toBe('ROWS')
    expect(truncated.partial).toBe(true)
    expect(truncated.complete).toBe(false)
  })

  it('sums rows for a filtered subset and keeps avg null at zero receipts', () => {
    expect(sumGroupedSalesRows([])).toEqual({
      gross: 0,
      net: 0,
      gst: 0,
      receipts: 0,
      qty: 0,
      avg: null,
    })
    expect(sumGroupedSalesRows([{ ...rows[0], receipts: 0 }]).avg).toBeNull()
  })
})

describe('sumGroupedSalesAdjustments', () => {
  it('sums supplied residuals (rounded to cents) and returns null if any is missing', () => {
    expect(sumGroupedSalesAdjustments([])).toBeNull()
    expect(
      sumGroupedSalesAdjustments([
        { gross: 10.005, net: 8.7, gst: 1.3 },
        { gross: 0.5, net: 0.43, gst: 0.07 },
      ]),
    ).toEqual({ gross: 10.51, net: 9.13, gst: 1.37 })
    expect(
      sumGroupedSalesAdjustments([{ gross: 1, net: 1, gst: 0 }, null]),
    ).toBeNull()
    expect(sumGroupedSalesAdjustments([undefined])).toBeNull()
  })
})
