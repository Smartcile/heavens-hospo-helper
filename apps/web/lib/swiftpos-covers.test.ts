import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_COVERS_GROUPS,
  SWIFTPOS_COVERS_GROUP_LABELS,
  buildCoversQueryParams,
  coversQueryError,
  mergeCoversComparison,
  parseCoversQuery,
  parseCoversReport,
  zeroCoversRow,
  type CoversRow,
  type CoversQuery,
  type SwiftPosCoversGroupBy,
} from '@/lib/swiftpos-covers'

function baseQuery(overrides: Partial<CoversQuery> = {}): CoversQuery {
  return {
    from: '2026-11-01',
    to: '2026-11-30',
    groupBy: 'day',
    location: null,
    terminal: null,
    clerk: null,
    table: null,
    compareFrom: null,
    compareTo: null,
    ...overrides,
  }
}

const CAMEL_REPORT = {
  groupBy: 'day',
  rows: [
    {
      key: '2026-11-01',
      label: '2026-11-01',
      adultCovers: 20,
      childCovers: 3,
      covers: 23,
      receipts: 10,
      coversPerReceipt: 2.3,
      gross: 460.5,
      avgSpendPerCover: 20.02,
    },
    {
      key: '2026-11-02',
      label: '2026-11-02',
      adultCovers: 0,
      childCovers: 0,
      covers: 0,
      receipts: 0,
      coversPerReceipt: null,
      gross: 0,
      avgSpendPerCover: null,
    },
  ],
  totals: {
    key: 'TOTAL',
    label: 'Total',
    adultCovers: 20,
    childCovers: 3,
    covers: 23,
    receipts: 10,
    coversPerReceipt: 2.3,
    gross: 460.5,
    avgSpendPerCover: 20.02,
  },
  comparison: {
    from: '2026-10-02',
    to: '2026-10-31',
    rows: [
      {
        key: '2026-11-01',
        label: '2026-11-01',
        adultCovers: 18,
        childCovers: 2,
        covers: 20,
        receipts: 9,
        coversPerReceipt: 2.22,
        gross: 400,
        avgSpendPerCover: 20,
      },
    ],
    totals: {
      key: 'TOTAL',
      label: 'Total',
      adultCovers: 18,
      childCovers: 2,
      covers: 20,
      receipts: 9,
      coversPerReceipt: 2.22,
      gross: 400,
      avgSpendPerCover: 20,
    },
  },
  truncated: false,
}

describe('parseCoversReport', () => {
  it('parses camelCase rows, totals and comparison and preserves null ratios', () => {
    const report = parseCoversReport(CAMEL_REPORT)

    expect(report.groupBy).toBe('day')
    expect(report.truncated).toBe(false)
    expect(report.rows).toHaveLength(2)
    expect(report.rows[0]).toEqual({
      key: '2026-11-01',
      label: '2026-11-01',
      adultCovers: 20,
      childCovers: 3,
      covers: 23,
      receipts: 10,
      coversPerReceipt: 2.3,
      gross: 460.5,
      avgSpendPerCover: 20.02,
    })
    expect(report.rows[1].coversPerReceipt).toBeNull()
    expect(report.rows[1].avgSpendPerCover).toBeNull()
    expect(report.totals.covers).toBe(23)
    expect(report.comparison).not.toBeNull()
    expect(report.comparison?.from).toBe('2026-10-02')
    expect(report.comparison?.to).toBe('2026-10-31')
    expect(report.comparison?.rows[0].covers).toBe(20)
    expect(report.comparison?.totals.gross).toBe(400)
  })

  it('parses PascalCase fields and tolerant truncated flags', () => {
    const report = parseCoversReport({
      GroupBy: 'location',
      Rows: [
        {
          Key: '1',
          Label: 'MAIN BAR',
          AdultCovers: 12,
          ChildCovers: 1,
          Covers: 13,
          Receipts: 5,
          CoversPerReceipt: 2.6,
          Gross: 220,
          AvgSpendPerCover: 16.92,
        },
      ],
      Totals: {
        Key: 'TOTAL',
        Label: 'Total',
        AdultCovers: 12,
        ChildCovers: 1,
        Covers: 13,
        Receipts: 5,
        CoversPerReceipt: 2.6,
        Gross: 220,
        AvgSpendPerCover: 16.92,
      },
      Comparison: null,
      Truncated: 'true',
    })

    expect(report.groupBy).toBe('location')
    expect(report.rows[0]).toMatchObject({ key: '1', label: 'MAIN BAR', covers: 13 })
    expect(report.comparison).toBeNull()
    expect(report.truncated).toBe(true)
  })

  it('treats an absent comparison as null and a string "false" as not truncated', () => {
    const report = parseCoversReport({
      groupBy: 'month',
      rows: [],
      truncated: 'false',
    })
    expect(report.comparison).toBeNull()
    expect(report.truncated).toBe(false)
  })

  it('falls back to zero totals when rows/totals are missing or empty', () => {
    const empty = parseCoversReport({})
    expect(empty.groupBy).toBe('day')
    expect(empty.rows).toEqual([])
    expect(empty.totals).toEqual(zeroCoversRow('TOTAL', 'Total'))
    expect(empty.totals.coversPerReceipt).toBeNull()
    expect(empty.totals.avgSpendPerCover).toBeNull()
    expect(empty.comparison).toBeNull()
    expect(empty.truncated).toBe(false)

    const nullBody = parseCoversReport(null)
    expect(nullBody.rows).toEqual([])
    expect(nullBody.totals).toEqual(zeroCoversRow('TOTAL', 'Total'))
  })

  it('treats an empty comparison object as null instead of fabricating a zero window', () => {
    const empty = parseCoversReport({ groupBy: 'day', rows: [], comparison: {} })
    expect(empty.comparison).toBeNull()
    const unrelated = parseCoversReport({ comparison: { note: 'nothing' } })
    expect(unrelated.comparison).toBeNull()
    const withRows = parseCoversReport({ comparison: { rows: [] } })
    expect(withRows.comparison).not.toBeNull()
    expect(withRows.comparison?.rows).toEqual([])
    expect(withRows.comparison?.totals).toEqual(zeroCoversRow('TOTAL', 'Total'))
  })

  it('drops malformed rows and backfills missing totals key/label', () => {
    const report = parseCoversReport({
      rows: [null, 'nope', { label: 'No key', covers: 2 }],
      totals: { covers: 4, receipts: 2 },
    })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({ key: '', label: 'No key', covers: 2, receipts: 0 })
    expect(report.totals.key).toBe('TOTAL')
    expect(report.totals.label).toBe('Total')
    expect(report.totals.covers).toBe(4)
  })

  it('exports a labelled whitelist for the seven groups', () => {
    expect(SWIFTPOS_COVERS_GROUPS).toEqual([
      'day',
      'month',
      'dow',
      'hour',
      'location',
      'terminal',
      'clerk',
    ])
    for (const group of SWIFTPOS_COVERS_GROUPS) {
      expect(SWIFTPOS_COVERS_GROUP_LABELS[group]).toBeTruthy()
    }
  })
})

describe('mergeCoversComparison', () => {
  const row = (key: string, covers: number, gross: number): CoversRow => ({
    ...zeroCoversRow(key, key),
    covers,
    gross,
  })

  it('matches rows by key and computes deltas/percentages', () => {
    const merged = mergeCoversComparison(
      [row('A', 15, 300), row('B', 5, 100)],
      [row('A', 10, 200), row('C', 8, 160)],
    )
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({
      coversDelta: 5,
      grossDelta: 100,
      receiptsDelta: 0,
      coversPct: 50,
    })
    expect(merged[1].previous).toBeNull()
    expect(merged[1].coversDelta).toBeNull()
    expect(merged[1].coversPct).toBeNull()
  })

  it('returns no previous/deltas when there is no comparison window and no pct at zero covers', () => {
    expect(mergeCoversComparison([row('A', 5, 100)], null)[0].previous).toBeNull()
    const zeroPrev = mergeCoversComparison([row('A', 5, 100)], [row('A', 0, 50)])
    expect(zeroPrev[0].coversDelta).toBe(5)
    expect(zeroPrev[0].coversPct).toBeNull()
  })
})

describe('coversQueryError', () => {
  it('accepts a valid base query and valid bounds', () => {
    expect(coversQueryError(baseQuery())).toBeNull()
    expect(coversQueryError(baseQuery({ from: null, to: null }))).toBeNull()
    expect(coversQueryError(baseQuery({ from: null }))).toBeNull()
    expect(coversQueryError(baseQuery({ to: null }))).toBeNull()
  })

  it('rejects an unknown groupBy (stricter than the vendor fallback)', () => {
    expect(coversQueryError(baseQuery({ groupBy: 'week' as SwiftPosCoversGroupBy }))).toBe(
      'GROUPBY MUST BE ONE OF DAY, MONTH, DOW, HOUR, LOCATION, TERMINAL, CLERK',
    )
  })

  it('rejects invalid dates and reversed ranges, allowing an unbounded side alone', () => {
    expect(coversQueryError(baseQuery({ from: '2026-13-01' }))).toBe(
      'FROM MUST BE A YYYY-MM-DD DATE',
    )
    expect(coversQueryError(baseQuery({ to: '2026-02-30' }))).toBe('TO MUST BE A YYYY-MM-DD DATE')
    expect(coversQueryError(baseQuery({ from: '2026-12-01', to: '2026-11-01' }))).toBe(
      'FROM MUST NOT BE AFTER TO',
    )
  })

  it('enforces each scalar filter bound', () => {
    expect(coversQueryError(baseQuery({ location: 1 }))).toBeNull()
    expect(coversQueryError(baseQuery({ location: 32767 }))).toBeNull()
    expect(coversQueryError(baseQuery({ location: 0 }))).toBe(
      'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767',
    )
    expect(coversQueryError(baseQuery({ location: 32768 }))).toBe(
      'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767',
    )
    expect(coversQueryError(baseQuery({ terminal: 1 }))).toBeNull()
    expect(coversQueryError(baseQuery({ terminal: 0 }))).toBe(
      'TERMINAL MUST BE A WHOLE NUMBER FROM 1 TO 2147483647',
    )
    expect(coversQueryError(baseQuery({ clerk: 2147483647 }))).toBeNull()
    expect(coversQueryError(baseQuery({ clerk: 0 }))).toBe(
      'CLERK MUST BE A WHOLE NUMBER FROM 1 TO 2147483647',
    )
    expect(coversQueryError(baseQuery({ table: 0 }))).toBeNull()
    expect(coversQueryError(baseQuery({ table: 2147483647 }))).toBeNull()
    expect(coversQueryError(baseQuery({ table: -1 }))).toBe(
      'TABLE MUST BE A WHOLE NUMBER FROM 0 TO 2147483647',
    )
    expect(coversQueryError(baseQuery({ table: 2147483648 }))).toBe(
      'TABLE MUST BE A WHOLE NUMBER FROM 0 TO 2147483647',
    )
    expect(coversQueryError(baseQuery({ location: 1.5 }))).toBe(
      'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767',
    )
  })

  it('validates the comparison pair, ordering, overlap and bounded current range', () => {
    const valid = baseQuery({ compareFrom: '2026-10-01', compareTo: '2026-10-31' })
    expect(coversQueryError(valid)).toBeNull()

    expect(
      coversQueryError(baseQuery({ compareFrom: '2026-10-01', compareTo: null })),
    ).toBe('PROVIDE BOTH COMPARE FROM AND COMPARE TO, OR NEITHER')
    expect(
      coversQueryError(baseQuery({ compareFrom: null, compareTo: '2026-10-31' })),
    ).toBe('PROVIDE BOTH COMPARE FROM AND COMPARE TO, OR NEITHER')
    expect(
      coversQueryError(baseQuery({ compareFrom: '2026-13-01', compareTo: '2026-10-31' })),
    ).toBe('COMPARE FROM MUST BE A YYYY-MM-DD DATE')
    expect(
      coversQueryError(baseQuery({ compareFrom: '2026-10-01', compareTo: 'bad' })),
    ).toBe('COMPARE TO MUST BE A YYYY-MM-DD DATE')
    expect(
      coversQueryError(baseQuery({ compareFrom: '2026-10-31', compareTo: '2026-10-01' })),
    ).toBe('COMPARE FROM MUST BE BEFORE COMPARE TO')
    expect(
      coversQueryError(baseQuery({ compareFrom: '2026-10-01', compareTo: '2026-10-01' })),
    ).toBe('COMPARE FROM MUST BE BEFORE COMPARE TO')
    // Boundary day belongs to both ranges.
    expect(
      coversQueryError(
        baseQuery({ from: '2026-11-10', to: '2026-11-20', compareFrom: '2026-11-01', compareTo: '2026-11-10' }),
      ),
    ).toBe('COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE')
    expect(
      coversQueryError(
        baseQuery({ from: '2026-11-10', to: '2026-11-20', compareFrom: '2026-11-15', compareTo: '2026-11-25' }),
      ),
    ).toBe('COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE')
    // An explicit comparison needs a bounded current range.
    expect(
      coversQueryError({
        ...baseQuery(),
        from: null,
        to: '2026-11-30',
        compareFrom: '2026-10-01',
        compareTo: '2026-10-31',
      }),
    ).toBe('AN EXPLICIT COMPARE WINDOW NEEDS A BOUNDED CURRENT RANGE')
    expect(
      coversQueryError({
        ...baseQuery(),
        from: '2026-11-01',
        to: null,
        compareFrom: '2026-10-01',
        compareTo: '2026-10-31',
      }),
    ).toBe('AN EXPLICIT COMPARE WINDOW NEEDS A BOUNDED CURRENT RANGE')
  })
})

describe('parseCoversQuery', () => {
  const today = '2026-12-15'

  it('defaults blank dates to today, groupBy to day and every filter to all', () => {
    const parsed = parseCoversQuery(new URLSearchParams(''), { today })
    expect(parsed).toEqual({
      ok: true,
      query: {
        from: today,
        to: today,
        groupBy: 'day',
        location: null,
        terminal: null,
        clerk: null,
        table: null,
        compareFrom: null,
        compareTo: null,
      },
    })
  })

  it('parses explicit dates, groupBy, filters, table 0 and a valid comparison', () => {
    const parsed = parseCoversQuery(
      new URLSearchParams(
        'from=2026-11-01&to=2026-11-30&groupBy=clerk&location=1&terminal=5&clerk=2&table=0&compareFrom=2026-10-01&compareTo=2026-10-31',
      ),
      { today },
    )
    expect(parsed).toEqual({
      ok: true,
      query: {
        from: '2026-11-01',
        to: '2026-11-30',
        groupBy: 'clerk',
        location: 1,
        terminal: 5,
        clerk: 2,
        table: 0,
        compareFrom: '2026-10-01',
        compareTo: '2026-10-31',
      },
    })
  })

  it('normalises an uppercase groupBy and treats a blank filter as ALL', () => {
    const parsed = parseCoversQuery(
      new URLSearchParams('groupBy=MONTH&location=&terminal=&clerk=&table='),
      { today },
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.query.groupBy).toBe('month')
      expect(parsed.query.location).toBeNull()
      expect(parsed.query.terminal).toBeNull()
      expect(parsed.query.clerk).toBeNull()
      expect(parsed.query.table).toBeNull()
    }
  })

  it('rejects an unknown groupBy with 400', () => {
    const parsed = parseCoversQuery(new URLSearchParams('groupBy=week'), { today })
    expect(parsed).toEqual({
      ok: false,
      error: 'GROUPBY MUST BE ONE OF DAY, MONTH, DOW, HOUR, LOCATION, TERMINAL, CLERK',
    })
  })

  it('rejects repeated and comma-separated filters instead of picking one', () => {
    for (const query of [
      'location=1&location=2',
      'terminal=5&terminal=6',
      'clerk=1&clerk=2',
      'table=0&table=1',
      'location=1,2',
      'terminal=5,6',
      'clerk=1,2',
      'table=0,1',
    ]) {
      const parsed = parseCoversQuery(new URLSearchParams(query), { today })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error).toContain('SINGLE VALUE')
    }
  })

  it('rejects repeated date/groupBy/compare params', () => {
    for (const query of [
      'from=2026-11-01&from=2026-11-02',
      'to=2026-11-01&to=2026-11-02',
      'groupBy=day&groupBy=month',
      'compareFrom=2026-10-01&compareFrom=2026-10-02',
      'compareTo=2026-10-31&compareTo=2026-10-30',
    ]) {
      const parsed = parseCoversQuery(new URLSearchParams(query), { today })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error).toContain('SINGLE VALUE')
    }
  })

  it('rejects malformed dates, reversed ranges and invalid numbers', () => {
    const cases: Array<[string, string]> = [
      ['from=2026-13-01', 'FROM MUST BE A YYYY-MM-DD DATE'],
      ['to=nope', 'TO MUST BE A YYYY-MM-DD DATE'],
      ['from=2026-12-01&to=2026-11-01', 'FROM MUST NOT BE AFTER TO'],
      ['location=0', 'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767'],
      ['location=MAIN', 'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767'],
      ['location=32768', 'LOCATION MUST BE A WHOLE NUMBER FROM 1 TO 32767'],
      ['terminal=0', 'TERMINAL MUST BE A WHOLE NUMBER FROM 1 TO 2147483647'],
      ['clerk=-1', 'CLERK MUST BE A WHOLE NUMBER FROM 1 TO 2147483647'],
      ['table=-1', 'TABLE MUST BE A WHOLE NUMBER FROM 0 TO 2147483647'],
      ['table=1.5', 'TABLE MUST BE A WHOLE NUMBER FROM 0 TO 2147483647'],
    ]
    for (const [query, error] of cases) {
      const parsed = parseCoversQuery(new URLSearchParams(query), { today })
      expect(parsed).toEqual({ ok: false, error })
    }
  })

  it('rejects lone, reversed, overlapping and unbounded comparisons', () => {
    const lone = parseCoversQuery(
      new URLSearchParams('from=2026-11-01&to=2026-11-30&compareFrom=2026-10-01'),
      { today },
    )
    expect(lone).toEqual({
      ok: false,
      error: 'PROVIDE BOTH COMPARE FROM AND COMPARE TO, OR NEITHER',
    })

    const reversed = parseCoversQuery(
      new URLSearchParams(
        'from=2026-11-01&to=2026-11-30&compareFrom=2026-10-31&compareTo=2026-10-01',
      ),
      { today },
    )
    expect(reversed).toEqual({ ok: false, error: 'COMPARE FROM MUST BE BEFORE COMPARE TO' })

    const overlap = parseCoversQuery(
      new URLSearchParams(
        'from=2026-11-01&to=2026-11-30&compareFrom=2026-11-15&compareTo=2026-11-25',
      ),
      { today },
    )
    expect(overlap).toEqual({
      ok: false,
      error: 'COMPARE WINDOW MUST NOT OVERLAP THE CURRENT RANGE',
    })
  })

  it('rejects an invalid today option rather than defaulting to a bad date', () => {
    const parsed = parseCoversQuery(new URLSearchParams(''), { today: 'bad' })
    expect(parsed).toEqual({ ok: false, error: 'TODAY MUST BE A YYYY-MM-DD DATE' })
  })

  it('rejects media, category and product filters as unsupported (400)', () => {
    const cases: Array<[string, string]> = [
      ['media=1', 'MEDIA FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT'],
      ['category=DRINKS', 'CATEGORY FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT'],
      ['product=ABC', 'PRODUCT FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT'],
      ['media=1&category=2&product=3', 'MEDIA FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT'],
      ['media=', 'MEDIA FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT'],
    ]
    for (const [query, error] of cases) {
      const parsed = parseCoversQuery(new URLSearchParams(query), { today })
      expect(parsed).toEqual({ ok: false, error })
    }
  })

  it('preserves venueId and refresh route params while still rejecting unsupported filters', () => {
    const accepted = parseCoversQuery(
      new URLSearchParams('venueId=A&refresh=1&from=2026-11-01&to=2026-11-02'),
      { today },
    )
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.query.from).toBe('2026-11-01')
      expect(accepted.query.to).toBe('2026-11-02')
    }
    const rejected = parseCoversQuery(
      new URLSearchParams('venueId=A&refresh=1&product=ABC'),
      { today },
    )
    expect(rejected).toEqual({
      ok: false,
      error: 'PRODUCT FILTER IS NOT SUPPORTED FOR COVERS — COVERS ARE A RECEIPT-HEADER FACT',
    })
  })
})

describe('buildCoversQueryParams', () => {
  it('emits groupBy, dates, filters (including table 0) and the compare pair', () => {
    const params = buildCoversQueryParams(
      baseQuery({
        location: 1,
        terminal: 5,
        clerk: 2,
        table: 0,
        compareFrom: '2026-10-01',
        compareTo: '2026-10-31',
      }),
    )
    expect(params.get('groupBy')).toBe('day')
    expect(params.get('from')).toBe('2026-11-01')
    expect(params.get('to')).toBe('2026-11-30')
    expect(params.get('location')).toBe('1')
    expect(params.get('terminal')).toBe('5')
    expect(params.get('clerk')).toBe('2')
    expect(params.get('table')).toBe('0')
    expect(params.get('compareFrom')).toBe('2026-10-01')
    expect(params.get('compareTo')).toBe('2026-10-31')
  })

  it('omits null filters, absent dates and an absent comparison', () => {
    const params = buildCoversQueryParams(
      baseQuery({ from: null, to: null, groupBy: 'hour', table: null }),
    )
    expect(params.get('groupBy')).toBe('hour')
    expect(params.has('from')).toBe(false)
    expect(params.has('to')).toBe(false)
    expect(params.has('location')).toBe(false)
    expect(params.has('terminal')).toBe(false)
    expect(params.has('clerk')).toBe(false)
    expect(params.has('table')).toBe(false)
    expect(params.has('compareFrom')).toBe(false)
    expect(params.has('compareTo')).toBe(false)
  })
})
