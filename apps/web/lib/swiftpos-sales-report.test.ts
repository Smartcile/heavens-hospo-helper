import { describe, expect, it } from 'vitest'
import {
  SALES_DATE_PRESETS,
  SWIFTPOS_SALES_REPORT_GROUPS,
  SWIFTPOS_SALES_REPORT_GROUP_BY_ERROR,
  SWIFTPOS_SALES_REPORT_GROUP_LABELS,
  SWIFTPOS_SALES_REPORT_MAX_RANGE_DAYS,
  buildSalesReportChart,
  clipSalesReportDayRows,
  formatSalesReportCount,
  formatSalesReportFetchedAt,
  formatSalesReportMoney,
  formatSalesReportShare,
  formatSalesReportSignedMoney,
  isTemporalSalesReportGroup,
  normaliseSalesReportDiscounts,
  normaliseSalesReportLocationScope,
  normaliseSalesReportOutsideRange,
  normaliseSalesReportPromotionPricing,
  parseSalesReportQuery,
  reconciledHeaderGross,
  salesDatePresetRange,
  salesReportAverage,
  salesReportDateRangeError,
  salesReportDiscountKindLabel,
  salesReportGroupLabel,
  salesReportRowLabel,
  salesReportScopeLocationIds,
  salesReportStatus,
  salesReportWarnings,
  sortSalesReportRows,
} from '@/lib/swiftpos-sales-report'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'

const TODAY = '2026-12-15'

describe('sales report groupBy whitelist', () => {
  it('matches the SwiftDOSnet contract list and labels every group', () => {
    expect([...SWIFTPOS_SALES_REPORT_GROUPS]).toEqual([
      'day',
      'week',
      'month',
      'hour',
      'dow',
      'location',
      'terminal',
      'clerk',
      'membertype',
      'product',
      'category',
      'printgroup',
      'media',
    ])
    for (const group of SWIFTPOS_SALES_REPORT_GROUPS) {
      expect(SWIFTPOS_SALES_REPORT_GROUP_LABELS[group]).toBeTruthy()
      expect(salesReportGroupLabel(group)).toBe(SWIFTPOS_SALES_REPORT_GROUP_LABELS[group])
    }
    expect(salesReportGroupLabel('nope')).toBe('NOPE')
    expect(salesReportGroupLabel('DAY')).toBe('DAY')
    for (const group of ['day', 'week', 'month', 'hour', 'dow']) {
      expect(isTemporalSalesReportGroup(group)).toBe(true)
    }
    for (const group of ['location', 'terminal', 'clerk', 'membertype', 'product', 'category', 'printgroup', 'media']) {
      expect(isTemporalSalesReportGroup(group)).toBe(false)
    }
  })
})

describe('parseSalesReportQuery', () => {
  it('defaults blank from/to/groupBy to the venue trading day + day', () => {
    const parsed = parseSalesReportQuery(new URLSearchParams(), { today: TODAY })
    expect(parsed).toEqual({
      ok: true,
      query: { from: TODAY, to: TODAY, groupBy: 'day', defaulted: true },
    })
  })

  it('keeps explicit ordered dates and accepts case-insensitive whitelist groupBy', () => {
    const parsed = parseSalesReportQuery(
      new URLSearchParams('from=2026-12-01&to=2026-12-15&groupBy=PRODUCT'),
      { today: TODAY },
    )
    expect(parsed).toEqual({
      ok: true,
      query: { from: '2026-12-01', to: '2026-12-15', groupBy: 'product', defaulted: false },
    })
    for (const group of SWIFTPOS_SALES_REPORT_GROUPS) {
      const one = parseSalesReportQuery(new URLSearchParams(`groupBy=${group}`), { today: TODAY })
      expect(one.ok && one.query.groupBy).toBe(group)
    }
  })

  it('rejects malformed, reversed and over-wide ranges', () => {
    expect(
      parseSalesReportQuery(new URLSearchParams('from=2026-13-01'), { today: TODAY }),
    ).toEqual({ ok: false, error: 'FROM MUST BE A YYYY-MM-DD DATE' })
    expect(
      parseSalesReportQuery(new URLSearchParams('to=2026-02-30'), { today: TODAY }),
    ).toEqual({ ok: false, error: 'TO MUST BE A YYYY-MM-DD DATE' })
    expect(
      parseSalesReportQuery(new URLSearchParams('from=2026-12-10&to=2026-12-01'), {
        today: TODAY,
      }),
    ).toEqual({ ok: false, error: 'FROM MUST NOT BE AFTER TO' })
    expect(salesReportDateRangeError('2024-01-01', '2024-12-31')).toBeNull()
    expect(salesReportDateRangeError('2024-01-01', '2025-01-01')).toContain('DATE RANGE TOO WIDE')
    expect(SWIFTPOS_SALES_REPORT_MAX_RANGE_DAYS).toBe(366)
    const tooWide = parseSalesReportQuery(
      new URLSearchParams('from=2025-01-01&to=2026-12-31'),
      { today: TODAY },
    )
    expect(tooWide.ok).toBe(false)
    if (!tooWide.ok) expect(tooWide.error).toContain('DATE RANGE TOO WIDE')
  })

  it('rejects unknown or repeated params and an invalid today', () => {
    const unknown = parseSalesReportQuery(new URLSearchParams('groupBy=weekday'), {
      today: TODAY,
    })
    expect(unknown).toEqual({ ok: false, error: SWIFTPOS_SALES_REPORT_GROUP_BY_ERROR })
    expect(SWIFTPOS_SALES_REPORT_GROUP_BY_ERROR).toContain('MEDIA')
    expect(
      parseSalesReportQuery(new URLSearchParams('from=2026-12-01&from=2026-12-02'), {
        today: TODAY,
      }),
    ).toEqual({
      ok: false,
      error: 'FROM MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED',
    })
    expect(
      parseSalesReportQuery(new URLSearchParams('groupBy=day&groupBy=hour'), { today: TODAY }),
    ).toEqual({
      ok: false,
      error: 'GROUPBY MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED',
    })
    expect(parseSalesReportQuery(new URLSearchParams(), { today: '2026-99-99' })).toEqual({
      ok: false,
      error: 'TODAY MUST BE A YYYY-MM-DD DATE',
    })
  })

  it('ignores unrelated query keys but rejects a repeated to date', () => {
    expect(
      parseSalesReportQuery(
        new URLSearchParams('from=2026-12-01&to=2026-12-15&unknown=1&groupBy=week'),
        { today: TODAY },
      ),
    ).toEqual({
      ok: true,
      query: { from: '2026-12-01', to: '2026-12-15', groupBy: 'week', defaulted: false },
    })
    expect(
      parseSalesReportQuery(new URLSearchParams('to=2026-12-01&to=2026-12-02'), {
        today: TODAY,
      }),
    ).toEqual({
      ok: false,
      error: 'TO MUST BE A SINGLE VALUE — REPEATED VALUES ARE NOT ALLOWED',
    })
  })
})

describe('salesDatePresetRange', () => {
  it('resolves venue-trading-day presets from the supplied key, including rollovers', () => {
    expect(SALES_DATE_PRESETS.map((p) => p.key)).toEqual([
      'today',
      'yesterday',
      'last7',
      'last30',
      'thisMonth',
      'lastMonth',
    ])
    expect(salesDatePresetRange('today', TODAY)).toEqual({ from: TODAY, to: TODAY })
    expect(salesDatePresetRange('yesterday', '2027-01-01')).toEqual({
      from: '2026-12-31',
      to: '2026-12-31',
    })
    expect(salesDatePresetRange('last7', TODAY)).toEqual({ from: '2026-12-09', to: TODAY })
    expect(salesDatePresetRange('last30', TODAY)).toEqual({ from: '2026-11-16', to: TODAY })
    expect(salesDatePresetRange('thisMonth', TODAY)).toEqual({
      from: '2026-12-01',
      to: TODAY,
    })
    expect(salesDatePresetRange('lastMonth', TODAY)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    })
    expect(salesDatePresetRange('lastMonth', '2027-01-15')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    })
    expect(salesDatePresetRange('today', '')).toEqual({ from: '', to: '' })
  })
})

describe('salesReportWarnings', () => {
  it('warns above 31 days but not at 31 or below', () => {
    const short = salesReportWarnings({
      from: '2026-11-15',
      to: '2026-12-15',
      groupBy: 'day',
      appliedLocations: [],
      configuredLocationCount: 0,
    })
    expect(short).toEqual([])
    const wide = salesReportWarnings({
      from: '2026-11-01',
      to: '2026-12-15',
      groupBy: 'day',
      appliedLocations: [],
      configuredLocationCount: 0,
    })
    expect(wide).toHaveLength(1)
    expect(wide[0]).toContain('WIDE RANGE')
  })

  it('warns when configured locations are not applied to a non-location breakdown', () => {
    const warned = salesReportWarnings({
      from: TODAY,
      to: TODAY,
      groupBy: 'hour',
      appliedLocations: [],
      configuredLocationCount: 2,
      hasUnscopedConfiguredLocations: true,
    })
    expect(warned.join(' ')).toContain('VENUE LOCATIONS CONFIGURED (2)')
    expect(warned.join(' ')).toContain('NO LOCATION FILTER SELECTED')
    expect(
      salesReportWarnings({
        from: TODAY,
        to: TODAY,
        groupBy: 'hour',
        appliedLocations: [1],
        configuredLocationCount: 2,
        hasUnscopedConfiguredLocations: true,
      }),
    ).toEqual([])
    expect(
      salesReportWarnings({
        from: TODAY,
        to: TODAY,
        groupBy: 'hour',
        appliedLocations: [],
        configuredLocationCount: 2,
        hasUnscopedConfiguredLocations: false,
      }),
    ).toEqual([])
    expect(
      salesReportWarnings({
        from: TODAY,
        to: TODAY,
        groupBy: 'location',
        appliedLocations: [],
        configuredLocationCount: 2,
        hasUnscopedConfiguredLocations: true,
      }),
    ).toEqual([])
  })

  it('replaces the every-location warning with a scoped notice when configured scope auto-applies (#552)', () => {
    const scoped = salesReportWarnings({
      from: TODAY,
      to: TODAY,
      groupBy: 'category',
      appliedLocations: [],
      configuredLocationCount: 1,
      hasUnscopedConfiguredLocations: true,
      configuredScopeApplied: true,
    })
    expect(scoped.join(' ')).toContain('VENUE LOCATIONS CONFIGURED (1)')
    expect(scoped.join(' ')).toContain('IS LIMITED TO THE VENUE CONFIGURED LOCATIONS')
    expect(scoped.join(' ')).not.toContain('COUNTS EVERY LOCATION')
  })

  it('notes when location rows/totals are restricted to configured locations', () => {
    const warned = salesReportWarnings({
      from: TODAY,
      to: TODAY,
      groupBy: 'location',
      appliedLocations: [],
      configuredLocationCount: 1,
      hasUnscopedConfiguredLocations: true,
      locationSubsetRestricted: true,
    })
    expect(warned.join(' ')).toContain('LIMITED TO THE VENUE CONFIGURED LOCATIONS')
    expect(warned.join(' ')).toContain('HEADER ADJUSTMENTS CANNOT BE ATTRIBUTED')
  })

  it('notes hidden out-of-range day rows with the sold-time vs receipt-time caveat (#578)', () => {
    const warned = salesReportWarnings({
      from: '2026-11-30',
      to: '2026-12-15',
      groupBy: 'day',
      appliedLocations: [],
      configuredLocationCount: 0,
      outsideRangeCount: 13,
    })
    expect(warned).toContain(
      '13 DAY ROWS OUTSIDE 11-30..12-15 HIDDEN — DAY BUCKETS USE SOLD TIME, TOTALS USE RECEIPT TIME',
    )
    const singular = salesReportWarnings({
      from: '2026-11-30',
      to: '2026-12-15',
      groupBy: 'day',
      appliedLocations: [],
      configuredLocationCount: 0,
      outsideRangeCount: 1,
    })
    expect(singular.join(' ')).toContain('1 DAY ROW OUTSIDE 11-30..12-15 HIDDEN')
    expect(
      salesReportWarnings({
        from: '2026-11-30',
        to: '2026-12-15',
        groupBy: 'day',
        appliedLocations: [],
        configuredLocationCount: 0,
        outsideRangeCount: 0,
      }),
    ).toEqual([])
  })
})

describe('clipSalesReportDayRows (#578)', () => {
  const row = (key: string, gross: number): SwiftPosGroupedSalesRow => ({
    key,
    label: key,
    gross,
    net: gross,
    gst: 0,
    receipts: 1,
    qty: 1,
    avg: null,
  })

  it('clips day rows to from..to and reports excluded count and gross', () => {
    const rows = [
      row('2026-10-18', 120),
      row('2026-11-29', 30.005),
      row('2026-11-30', 500),
      row('2026-12-15', 400),
      row('2026-12-16', 20),
    ]
    const clipped = clipSalesReportDayRows(rows, {
      from: '2026-11-30',
      to: '2026-12-15',
      groupBy: 'day',
    })
    expect(clipped.rows.map((r) => r.key)).toEqual(['2026-11-30', '2026-12-15'])
    expect(clipped.outsideRange).toEqual({ count: 3, gross: 170.01 })
    expect(rows).toHaveLength(5)
  })

  it('keeps non-date keys and leaves non-day groups untouched', () => {
    const mixed = [row('TOTAL', 10), row('2026-12-15', 5), row('2026-12-16', 7)]
    const clipped = clipSalesReportDayRows(mixed, {
      from: '2026-12-15',
      to: '2026-12-15',
      groupBy: 'day',
    })
    expect(clipped.rows.map((r) => r.key)).toEqual(['TOTAL', '2026-12-15'])
    expect(clipped.outsideRange).toEqual({ count: 1, gross: 7 })

    const product = [row('2026-10-18', 10), row('2026-12-15', 5)]
    const untouched = clipSalesReportDayRows(product, {
      from: '2026-12-15',
      to: '2026-12-15',
      groupBy: 'product',
    })
    expect(untouched.rows).toEqual(product)
    expect(untouched.outsideRange).toEqual({ count: 0, gross: 0 })
  })

  it('is a no-op for invalid or reversed ranges', () => {
    const rows = [row('2026-12-15', 5)]
    for (const options of [
      { from: 'bad', to: '2026-12-15', groupBy: 'day' },
      { from: '2026-12-15', to: '2026-12-14', groupBy: 'day' },
    ]) {
      const clipped = clipSalesReportDayRows(rows, options)
      expect(clipped.rows).toEqual(rows)
      expect(clipped.outsideRange).toEqual({ count: 0, gross: 0 })
    }
  })
})

describe('normaliseSalesReportOutsideRange (#578)', () => {
  it('parses additive outsideRange metadata tolerantly', () => {
    expect(normaliseSalesReportOutsideRange({ count: '3', gross: '170.005' })).toEqual({
      count: 3,
      gross: 170.01,
    })
    expect(normaliseSalesReportOutsideRange({ count: 0, gross: 0 })).toEqual({
      count: 0,
      gross: 0,
    })
    expect(normaliseSalesReportOutsideRange({ count: -1, gross: 1 })).toBeNull()
    expect(normaliseSalesReportOutsideRange({ count: 'x' })).toBeNull()
    expect(normaliseSalesReportOutsideRange(null)).toBeNull()
  })
})

describe('locationScope helpers (#552)', () => {
  it('parses additive locationScope metadata tolerantly', () => {
    expect(normaliseSalesReportLocationScope({ source: 'configured', locations: ['2', 1] })).toEqual({
      source: 'CONFIGURED',
      locations: [1, 2],
    })
    expect(normaliseSalesReportLocationScope({ source: 'ALL', locations: [1] })).toEqual({
      source: 'ALL',
      locations: [],
    })
    expect(normaliseSalesReportLocationScope({ source: 'NOPE' })).toBeNull()
    expect(normaliseSalesReportLocationScope(null)).toBeNull()
  })

  it('derives scope ids from locationScope with legacy appliedLocations fallback', () => {
    expect(
      salesReportScopeLocationIds({
        locationScope: { source: 'CONFIGURED', locations: [1] },
        appliedLocations: [],
      }),
    ).toEqual(['1'])
    expect(
      salesReportScopeLocationIds({
        locationScope: { source: 'EXPLICIT', locations: [2] },
        appliedLocations: [2],
      }),
    ).toEqual(['2'])
    expect(
      salesReportScopeLocationIds({
        locationScope: { source: 'ALL', locations: [] },
        appliedLocations: [2],
      }),
    ).toEqual([])
    expect(salesReportScopeLocationIds({ appliedLocations: [2] })).toEqual(['2'])
  })
})

describe('formatting + share helpers', () => {
  it('formats money/count/share/avg with em dashes and never NaN', () => {
    expect(formatSalesReportMoney(12.5)).toBe('$12.50')
    expect(formatSalesReportMoney(null)).toBe('—')
    expect(formatSalesReportMoney(undefined)).toBe('—')
    expect(formatSalesReportMoney(Number.NaN)).toBe('—')
    expect(formatSalesReportSignedMoney(10)).toBe('+$10.00')
    expect(formatSalesReportSignedMoney(-2.5)).toBe('-$2.50')
    expect(formatSalesReportSignedMoney(0)).toBe('$0.00')
    expect(formatSalesReportCount(12)).toBe('12')
    expect(formatSalesReportCount(1.5)).toBe('1.50')
    expect(formatSalesReportCount(null)).toBe('—')
    expect(formatSalesReportShare(25, 100)).toBe('25.0%')
    expect(formatSalesReportShare(0, 0)).toBe('—')
    expect(formatSalesReportShare(Number.NaN, 100)).toBe('—')
    expect(salesReportAverage({ gross: 100, receipts: 4, avg: 25 })).toBe(25)
    expect(salesReportAverage({ gross: 100, receipts: 4, avg: null })).toBe(25)
    expect(salesReportAverage({ gross: 100, receipts: 0, avg: null })).toBeNull()
  })

  it('computes reconciled header gross only when vendor totals and adjustments are present', () => {
    expect(reconciledHeaderGross(100, null)).toBeNull()
    expect(reconciledHeaderGross(100, undefined)).toBeNull()
    expect(reconciledHeaderGross(100, { gross: 10, net: 10, gst: 0 })).toBe(110)
    expect(reconciledHeaderGross(100.005, { gross: 0.01, net: 0.01, gst: 0 })).toBe(100.02)
    expect(reconciledHeaderGross(100, { gross: 0, net: 0, gst: 0 })).toBe(100)
    expect(reconciledHeaderGross(100, { gross: 10, net: 10, gst: 0 }, 'ROWS')).toBeNull()
    expect(reconciledHeaderGross(100, { gross: 10, net: 10, gst: 0 }, 'VENDOR')).toBe(110)
  })

  it('uses the vendor label, then the location option, then the key', () => {
    const options = [{ id: '1', name: 'MAIN BAR' }]
    expect(salesReportRowLabel({ key: '1', label: ' BAR ' }, options)).toBe('BAR')
    expect(salesReportRowLabel({ key: '1', label: '' }, options)).toBe('MAIN BAR')
    expect(salesReportRowLabel({ key: '9', label: '' }, options)).toBe('9')
    expect(salesReportRowLabel({ key: '', label: '' }, options)).toBe('—')
  })

  it('resolves status precedence: truncated > partial > complete', () => {
    expect(salesReportStatus({ truncated: false, partial: false, complete: true })).toBe('COMPLETE')
    expect(salesReportStatus({ truncated: false, partial: true, complete: false })).toBe('PARTIAL')
    expect(salesReportStatus({ truncated: false, partial: false, complete: false })).toBe('PARTIAL')
    expect(salesReportStatus({ truncated: true, partial: true, complete: false })).toBe('TRUNCATED')
  })

  it('formats fetchedAt in the venue timezone', () => {
    expect(formatSalesReportFetchedAt('2026-12-15T01:02:03.000Z', 'Pacific/Auckland')).toBe(
      '2026-12-15 14:02',
    )
    expect(formatSalesReportFetchedAt('2026-12-15T01:02:03.000Z', 'UTC')).toBe(
      '2026-12-15 01:02',
    )
    expect(formatSalesReportFetchedAt('', 'UTC')).toBe('—')
    expect(formatSalesReportFetchedAt('not-a-date', 'UTC')).toBe('—')
  })
})

describe('buildSalesReportChart', () => {
  const row = (key: string, gross: number, label = ''): SwiftPosGroupedSalesRow => ({
    key,
    label,
    gross,
    net: gross,
    gst: 0,
    receipts: 1,
    qty: 1,
    avg: null,
  })

  it('sorts temporal groups chronologically/numerically and keeps every bucket', () => {
    const days = buildSalesReportChart(
      [row('2026-12-03', 30), row('2026-12-01', 10), row('2026-12-02', 20)],
      'day',
    )
    expect(days.mode).toBe('temporal')
    expect(days.points.map((p) => p.key)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect(days.maxGross).toBe(30)
    expect(days.hiddenCount).toBe(0)

    const hours = buildSalesReportChart([row('14', 5, '14:00'), row('9', 10, '09:00')], 'hour')
    expect(hours.points.map((p) => p.key)).toEqual(['9', '14'])

    const dow = buildSalesReportChart([row('6', 1, 'Sa'), row('0', 2, 'Su')], 'dow')
    expect(dow.points.map((p) => p.key)).toEqual(['0', '6'])
  })

  it('ranks non-temporal dimensions by gross and caps the charted bars', () => {
    const ranked = buildSalesReportChart(
      [
        row('a', 10, 'A'),
        row('b', 50, 'B'),
        row('c', 30, 'C'),
        row('d', -5, 'D'),
      ],
      'product',
      { maxBars: 2 },
    )
    expect(ranked.mode).toBe('ranked')
    expect(ranked.points.map((p) => p.key)).toEqual(['b', 'c'])
    expect(ranked.hiddenCount).toBe(2)
    expect(ranked.maxGross).toBe(50)
  })

  it('keeps single-bar and negative/zero values with a non-negative maxGross', () => {
    const single = buildSalesReportChart([row('2026-12-15', 42)], 'day')
    expect(single.points.map((p) => p.key)).toEqual(['2026-12-15'])
    expect(single.maxGross).toBe(42)

    const negatives = buildSalesReportChart(
      [row('a', -5, 'NEG'), row('b', 0, 'ZERO')],
      'product',
    )
    expect(negatives.points.map((p) => p.key)).toEqual(['b', 'a'])
    expect(negatives.maxGross).toBe(0)
    const negativesTemporal = buildSalesReportChart(
      [row('2026-12-14', -5), row('2026-12-15', 0)],
      'day',
    )
    expect(negativesTemporal.points.map((p) => p.gross)).toEqual([-5, 0])
    expect(negativesTemporal.maxGross).toBe(0)
  })

  it('returns an empty series for no rows', () => {
    expect(buildSalesReportChart([], 'day')).toEqual({
      mode: 'temporal',
      points: [],
      hiddenCount: 0,
      maxGross: 0,
    })
  })
})

describe('sortSalesReportRows', () => {
  const row = (key: string, gross = 1): SwiftPosGroupedSalesRow => ({
    key,
    label: key,
    gross,
    net: gross,
    gst: 0,
    receipts: 1,
    qty: 1,
    avg: null,
  })

  it('sorts temporal rows chronologically/numerically for merged location responses', () => {
    expect(
      sortSalesReportRows(
        [row('2026-12-15'), row('2026-12-14'), row('2026-12-16')],
        'day',
      ).map((r) => r.key),
    ).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
    expect(
      sortSalesReportRows(
        [row('2026-12-21'), row('2026-12-14'), row('2026-12-07')],
        'week',
      ).map((r) => r.key),
    ).toEqual(['2026-12-07', '2026-12-14', '2026-12-21'])
    expect(
      sortSalesReportRows([row('2026-11'), row('2026-12'), row('2026-10')], 'month').map(
        (r) => r.key,
      ),
    ).toEqual(['2026-10', '2026-11', '2026-12'])
    expect(
      sortSalesReportRows([row('6'), row('0'), row('3')], 'dow').map((r) => r.key),
    ).toEqual(['0', '3', '6'])
    expect(
      sortSalesReportRows([row('14'), row('9')], 'hour').map((r) => r.key),
    ).toEqual(['9', '14'])
  })

  it('leaves non-temporal dimensions in their existing order and does not mutate input', () => {
    const input = [row('b', 10), row('a', 50), row('c', 20)]
    const sorted = sortSalesReportRows(input, 'product')
    expect(sorted.map((r) => r.key)).toEqual(['b', 'a', 'c'])
    expect(sorted).not.toBe(input)
    expect(input.map((r) => r.key)).toEqual(['b', 'a', 'c'])
  })
})

describe('applied discounts + promotion pricing normalisers (#671)', () => {
  it('normalises the additive blocks and keeps absent/malformed as null', () => {
    expect(normaliseSalesReportDiscounts(undefined)).toBeNull()
    expect(normaliseSalesReportDiscounts({ nope: true })).toBeNull()
    expect(normaliseSalesReportDiscounts([])).toEqual([])
    expect(
      normaliseSalesReportDiscounts([
        { kind: 'promotion', id: 18, lines: 12, receipts: 8, amount: 45 },
      ]),
    ).toEqual([{ kind: 'promotion', id: 18, lines: 12, receipts: 8, amount: 45 }])

    expect(normaliseSalesReportPromotionPricing(undefined)).toBeNull()
    expect(normaliseSalesReportPromotionPricing({})).toBeNull()
    expect(
      normaliseSalesReportPromotionPricing({
        lines: 12,
        actualGross: 180,
        standardGross: 225,
        discount: 45,
      }),
    ).toEqual({ lines: 12, actualGross: 180, standardGross: 225, discount: 45 })
  })

  it('labels the three discount bucket kinds', () => {
    expect(salesReportDiscountKindLabel('promotion')).toBe('PROMOTION')
    expect(salesReportDiscountKindLabel('discount')).toBe('DISCOUNT')
    expect(salesReportDiscountKindLabel('mixmatch')).toBe('MIX & MATCH')
    expect(salesReportDiscountKindLabel('other')).toBe('OTHER')
  })
})
