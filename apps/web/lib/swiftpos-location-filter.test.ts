import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_LOCATION_FILTER_MAX,
  appendLocationParams,
  describeLocationFilter,
  filterDocketsByLocations,
  filterSwiftPosClocksByLocations,
  mergeClerkSalesCalls,
  mergeCoversCalls,
  mergeGroupedSalesCalls,
  mergeSwiftPosLocationOptions,
  normaliseAppliedLocationIds,
  normaliseLocationIdList,
  parseLocationFilterParams,
  parseVenueLocationIdsInput,
  resolveSwiftPosLocationScope,
  restrictGroupedSalesToLocations,
  selectVenueSwiftPosLocations,
  type ClerkSalesCallResult,
  type CoversCallResult,
  type GroupedSalesCallResult,
} from './swiftpos-location-filter'
import type { SwiftPosLookupOption } from './swiftpos-connection'

const LOCATIONS: SwiftPosLookupOption[] = [
  { id: '1', name: 'AKARANA EATERY' },
  { id: '2', name: 'EVENTS' },
  { id: '10', name: 'UPSTAIRS' },
]

describe('parseLocationFilterParams', () => {
  it('is empty with no location param', () => {
    expect(parseLocationFilterParams(new URLSearchParams(''))).toEqual({ ok: true, locations: [] })
  })

  it('accepts repeated and comma-separated ids, deduped and sorted', () => {
    const parsed = parseLocationFilterParams(
      new URLSearchParams('location=10&location=2&location=1&location=2'),
    )
    expect(parsed).toEqual({ ok: true, locations: [1, 2, 10] })
    expect(parseLocationFilterParams(new URLSearchParams('location=2,1'))).toEqual({
      ok: true,
      locations: [1, 2],
    })
  })

  it('rejects blank, non-numeric, zero, negative and out-of-range values (never silently drops)', () => {
    for (const query of [
      'location=',
      'location=abc',
      'location=0',
      'location=-1',
      'location=32768',
      'location=1&location=nope',
    ]) {
      const parsed = parseLocationFilterParams(new URLSearchParams(query))
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error.length).toBeGreaterThan(0)
    }
  })

  it('accepts the full 16-location cap and rejects 17', () => {
    const sixteen = Array.from({ length: SWIFTPOS_LOCATION_FILTER_MAX }, (_, i) => `location=${i + 1}`).join('&')
    const ok = parseLocationFilterParams(new URLSearchParams(sixteen))
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.locations).toHaveLength(16)

    const seventeen = `${sixteen}&location=17`
    const over = parseLocationFilterParams(new URLSearchParams(seventeen))
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.error).toMatch(/TOO MANY LOCATIONS/)
  })
})

describe('normaliseLocationIdList + parseVenueLocationIdsInput', () => {
  it('keeps whole location numbers 1..32767, deduped and sorted', () => {
    expect(normaliseLocationIdList(['10', 2, '2', ' ', 'abc', '0', '32768', 1])).toEqual([
      '1',
      '2',
      '10',
    ])
    expect(normaliseLocationIdList('nope')).toEqual([])
  })

  it('validates a venue PUT payload strictly', () => {
    expect(parseVenueLocationIdsInput(['2', 1, '1'])).toEqual({ ok: true, ids: ['1', '2'] })
    expect(parseVenueLocationIdsInput([])).toEqual({ ok: true, ids: [] })
    for (const bad of ['1', null, { ids: [1] }, ['1', '0'], ['abc'], [32768]]) {
      const parsed = parseVenueLocationIdsInput(bad)
      expect(parsed.ok).toBe(false)
    }
  })
})

describe('selectVenueSwiftPosLocations', () => {
  it('returns every lookup location in lookup order when unconfigured (legacy)', () => {
    expect(selectVenueSwiftPosLocations([], LOCATIONS)).toEqual(LOCATIONS)
    expect(selectVenueSwiftPosLocations(null, LOCATIONS)).toEqual(LOCATIONS)
  })

  it('limits to configured locations in lookup order and keeps missing saved ids', () => {
    expect(selectVenueSwiftPosLocations(['10', '1'], LOCATIONS)).toEqual([
      { id: '1', name: 'AKARANA EATERY' },
      { id: '10', name: 'UPSTAIRS' },
    ])
    expect(selectVenueSwiftPosLocations(['2', '99'], LOCATIONS)).toEqual([
      { id: '2', name: 'EVENTS' },
      { id: '99', name: '' },
    ])
  })
})

describe('resolveSwiftPosLocationScope (#552)', () => {
  it('keeps the legacy all-location scope when configured is empty or covers every cached lookup', () => {
    expect(
      resolveSwiftPosLocationScope({ appliedLocations: [], configuredIds: [], lookupLocations: LOCATIONS }),
    ).toEqual({ source: 'ALL', locations: [], hasUnscopedConfiguredLocations: false })
    expect(
      resolveSwiftPosLocationScope({
        appliedLocations: [],
        configuredIds: ['1', '2', '10'],
        lookupLocations: LOCATIONS,
      }),
    ).toEqual({ source: 'ALL', locations: [], hasUnscopedConfiguredLocations: false })
  })

  it('auto-scopes to configured locations when they exclude a lookup or lookups are unknown', () => {
    expect(
      resolveSwiftPosLocationScope({
        appliedLocations: [],
        configuredIds: ['2', '1'],
        lookupLocations: LOCATIONS,
      }),
    ).toEqual({ source: 'CONFIGURED', locations: [1, 2], hasUnscopedConfiguredLocations: true })
    expect(
      resolveSwiftPosLocationScope({
        appliedLocations: [],
        configuredIds: ['1'],
        lookupLocations: [],
      }),
    ).toEqual({ source: 'CONFIGURED', locations: [1], hasUnscopedConfiguredLocations: true })
  })

  it('lets an explicit location= selection win over the configured list', () => {
    expect(
      resolveSwiftPosLocationScope({
        appliedLocations: [2],
        configuredIds: ['1'],
        lookupLocations: LOCATIONS,
      }),
    ).toEqual({ source: 'EXPLICIT', locations: [2], hasUnscopedConfiguredLocations: true })
  })
})

describe('describeLocationFilter + appendLocationParams', () => {
  it('describes ALL / names / fallback location numbers', () => {
    expect(describeLocationFilter([], LOCATIONS)).toBe('ALL LOCATIONS')
    expect(describeLocationFilter(['1', '10'], LOCATIONS)).toBe('AKARANA EATERY + UPSTAIRS')
    expect(describeLocationFilter([9], LOCATIONS)).toBe('LOCATION 9')
  })

  it('appends repeated location params without disturbing the existing query', () => {
    expect(appendLocationParams('/api/x', [])).toBe('/api/x')
    expect(appendLocationParams('/api/x', ['1', '2'])).toBe('/api/x?location=1&location=2')
    expect(appendLocationParams('/api/x?pace=1&refresh=1', ['2'])).toBe(
      '/api/x?pace=1&refresh=1&location=2',
    )
  })

  it('normalises appliedLocations payloads', () => {
    expect(normaliseAppliedLocationIds(['2', 1, '1', 'x', 0])).toEqual([1, 2])
    expect(normaliseAppliedLocationIds(null)).toEqual([])
  })
})

describe('mergeGroupedSalesCalls', () => {
  const success = (
    rows: { key: string; gross: number; net: number; gst: number; receipts: number; qty: number }[],
    totals: { gross: number; net: number; gst: number; receipts: number; qty: number },
    extra: Partial<{
      truncated: boolean
      partial: boolean
      complete: boolean
      durationMs: number
      totalsSource: 'VENDOR' | 'ROWS'
      adjustments: { gross: number; net: number; gst: number } | null
      discounts: Array<{
        kind: string
        id: number
        lines: number
        receipts: number
        amount: number
      }> | null
      promotionPricing: {
        lines: number
        actualGross: number
        standardGross: number
        discount: number
      } | null
      attributionApplied: boolean
    }> = {},
  ): GroupedSalesCallResult => ({
    ok: true,
    rows: rows.map((row) => ({ ...row, label: row.key, avg: null })),
    totals: { ...totals, avg: null },
    ...(extra.totalsSource ? { totalsSource: extra.totalsSource } : {}),
    ...(extra.adjustments !== undefined ? { adjustments: extra.adjustments } : {}),
    ...(extra.discounts !== undefined ? { discounts: extra.discounts } : {}),
    ...(extra.promotionPricing !== undefined ? { promotionPricing: extra.promotionPricing } : {}),
    ...(extra.attributionApplied !== undefined
      ? { attributionApplied: extra.attributionApplied }
      : {}),
    truncated: extra.truncated ?? false,
    partial: extra.partial ?? false,
    complete: extra.complete ?? true,
    durationMs: extra.durationMs ?? 10,
  })

  const failure = (kind: 'AUTH_FAILED' | 'UNAVAILABLE' | 'CONTRACT'): GroupedSalesCallResult => ({
    ok: false,
    kind,
    status: 502,
    body: { error: 'boom' },
  })

  it('sums totals, rows by key (hour buckets) and recomputes avg', () => {
    const merged = mergeGroupedSalesCalls([
      success(
        [{ key: '9', gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 }],
        { gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 },
      ),
      success(
        [
          { key: '9', gross: 50, net: 45, gst: 5, receipts: 1, qty: 2 },
          { key: '14', gross: 250, net: 220, gst: 30, receipts: 3, qty: 6 },
        ],
        { gross: 300, net: 265, gst: 35, receipts: 4, qty: 8 },
      ),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.rows).toEqual([
      { key: '9', label: '9', gross: 150, net: 135, gst: 15, receipts: 3, qty: 6, avg: 50 },
      { key: '14', label: '14', gross: 250, net: 220, gst: 30, receipts: 3, qty: 6, avg: null },
    ])
    expect(merged.totals).toEqual({
      gross: 400,
      net: 355,
      gst: 45,
      receipts: 6,
      qty: 12,
      avg: 66.67,
    })
    expect(merged.partial).toBe(false)
    expect(merged.truncated).toBe(false)
    expect(merged.complete).toBe(true)
    expect(merged.calls).toBe(2)
    expect(merged.durationMs).toBe(10)
  })

  it('propagates attribution confirmation only when every successful call echoed it and drops adjustments (#552)', () => {
    const rows = [{ key: '1', gross: 100, net: 90, gst: 10, receipts: 2, qty: 2 }]
    const totals = { gross: 100, net: 90, gst: 10, receipts: 2, qty: 2 }
    const both = mergeGroupedSalesCalls([
      success(rows, totals, { attributionApplied: true, adjustments: { gross: 5, net: 5, gst: 0 } }),
      success(rows, totals, { attributionApplied: true, adjustments: { gross: 5, net: 5, gst: 0 } }),
    ])
    expect(both.ok).toBe(true)
    if (both.ok) {
      expect(both.attributionApplied).toBe(true)
      expect(both.adjustments).toBeNull()
    }

    const mixed = mergeGroupedSalesCalls([
      success(rows, totals, { attributionApplied: true }),
      success(rows, totals, { attributionApplied: false, adjustments: { gross: 2, net: 2, gst: 0 } }),
    ])
    expect(mixed.ok).toBe(true)
    if (mixed.ok) expect(mixed.attributionApplied).toBe(false)

    const legacy = mergeGroupedSalesCalls([success(rows, totals), success(rows, totals)])
    expect(legacy.ok).toBe(true)
    if (legacy.ok) expect(legacy.attributionApplied).toBe(false)
  })

  it('marks one failed location partial/incomplete and keeps the successful totals', () => {
    const merged = mergeGroupedSalesCalls([
      success(
        [{ key: '1', gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 }],
        { gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 },
      ),
      failure('UNAVAILABLE'),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.totals.gross).toBe(100)
    expect(merged.partial).toBe(true)
    expect(merged.complete).toBe(false)
  })

  it('propagates truncation and complete=false', () => {
    const merged = mergeGroupedSalesCalls([
      success([], { gross: 0, net: 0, gst: 0, receipts: 0, qty: 0 }, { truncated: true, complete: false }),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.truncated).toBe(true)
    expect(merged.complete).toBe(false)
  })

  it('sums adjustments only when every successful call supplied one', () => {
    const summed = mergeGroupedSalesCalls([
      success(
        [{ key: '1', gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 }],
        { gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 },
        { adjustments: { gross: 5, net: 5, gst: 0 }, totalsSource: 'VENDOR' },
      ),
      success(
        [{ key: '1', gross: 50, net: 45, gst: 5, receipts: 1, qty: 2 }],
        { gross: 50, net: 45, gst: 5, receipts: 1, qty: 2 },
        { adjustments: { gross: 0.5, net: 0.5, gst: 0 }, totalsSource: 'VENDOR' },
      ),
    ])
    expect(summed.ok).toBe(true)
    if (!summed.ok) return
    expect(summed.adjustments).toEqual({ gross: 5.5, net: 5.5, gst: 0 })
    expect(summed.totalsSource).toBe('VENDOR')

    const mixed = mergeGroupedSalesCalls([
      success(
        [{ key: '1', gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 }],
        { gross: 100, net: 90, gst: 10, receipts: 2, qty: 4 },
        { adjustments: { gross: 5, net: 5, gst: 0 }, totalsSource: 'ROWS' },
      ),
      success(
        [{ key: '1', gross: 50, net: 45, gst: 5, receipts: 1, qty: 2 }],
        { gross: 50, net: 45, gst: 5, receipts: 1, qty: 2 },
      ),
    ])
    expect(mixed.ok).toBe(true)
    if (!mixed.ok) return
    expect(mixed.adjustments).toBeNull()
    expect(mixed.totalsSource).toBe('ROWS')
  })

  it('merges discounts by kind + id and sums promotion pricing across calls (#671)', () => {
    const rows = [{ key: '1', gross: 100, net: 90, gst: 10, receipts: 2, qty: 2 }]
    const totals = { gross: 100, net: 90, gst: 10, receipts: 2, qty: 2 }
    const merged = mergeGroupedSalesCalls([
      success(rows, totals, {
        discounts: [
          { kind: 'promotion', id: 18, lines: 2, receipts: 1, amount: 4 },
          { kind: 'discount', id: 11, lines: 3, receipts: 2, amount: 10 },
        ],
        promotionPricing: { lines: 4, actualGross: 60, standardGross: 75, discount: 15 },
      }),
      success(rows, totals, {
        discounts: [{ kind: 'discount', id: 11, lines: 1, receipts: 1, amount: 2.5 }],
        promotionPricing: null,
      }),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.discounts).toEqual([
      { kind: 'discount', id: 11, lines: 4, receipts: 3, amount: 12.5 },
      { kind: 'promotion', id: 18, lines: 2, receipts: 1, amount: 4 },
    ])
    expect(merged.promotionPricing).toEqual({
      lines: 4,
      actualGross: 60,
      standardGross: 75,
      discount: 15,
    })

    const legacy = mergeGroupedSalesCalls([success(rows, totals), success(rows, totals)])
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect(legacy.discounts).toBeNull()
      expect(legacy.promotionPricing).toBeNull()
    }

    const mixed = mergeGroupedSalesCalls([
      success(rows, totals, {
        discounts: [{ kind: 'discount', id: 11, lines: 1, receipts: 1, amount: 1 }],
      }),
      success(rows, totals),
    ])
    expect(mixed.ok).toBe(true)
    if (mixed.ok) expect(mixed.discounts).toBeNull()
  })

  it('fails the merge on a global auth failure or when every call fails', () => {
    const auth = mergeGroupedSalesCalls([
      success([], { gross: 1, net: 1, gst: 0, receipts: 1, qty: 1 }),
      failure('AUTH_FAILED'),
    ])
    expect(auth.ok).toBe(false)
    if (!auth.ok) expect(auth.kind).toBe('AUTH_FAILED')

    const allFailed = mergeGroupedSalesCalls([failure('UNAVAILABLE'), failure('UNAVAILABLE')])
    expect(allFailed.ok).toBe(false)
    if (!allFailed.ok) expect(allFailed.kind).toBe('UNAVAILABLE')
  })
})

describe('mergeClerkSalesCalls', () => {
  const ok = (
    rows: { clerkId: string; label: string; gross: number; net: number; receipts: number }[],
    totals: { gross: number; net: number; receipts: number } | null = null,
    truncated = false,
  ): ClerkSalesCallResult => ({ ok: true, rows, totals, truncated })

  it('sums rows by clerk id case-insensitively and totals when every call has them', () => {
    const merged = mergeClerkSalesCalls([
      ok([{ clerkId: 'cl1', label: 'Jane', gross: 100, net: 87, receipts: 2 }], {
        gross: 100,
        net: 87,
        receipts: 2,
      }),
      ok([{ clerkId: 'CL1', label: '', gross: 50, net: 43, receipts: 1 }], {
        gross: 50,
        net: 43,
        receipts: 1,
      }),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.rows).toEqual([
      { clerkId: 'cl1', label: 'Jane', gross: 150, net: 130, receipts: 3 },
    ])
    expect(merged.totals).toEqual({ gross: 150, net: 130, receipts: 3 })
    expect(merged.complete).toBe(true)
  })

  it('returns null totals when a successful call omits vendor totals', () => {
    const merged = mergeClerkSalesCalls([
      ok([{ clerkId: '1', label: 'A', gross: 10, net: 9, receipts: 1 }], {
        gross: 10,
        net: 9,
        receipts: 1,
      }),
      ok([{ clerkId: '2', label: 'B', gross: 20, net: 18, receipts: 2 }], null),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.totals).toBeNull()
    expect(merged.rows).toHaveLength(2)
  })

  it('marks a failed location partial, and auth fails the merge', () => {
    const partial = mergeClerkSalesCalls([
      ok([{ clerkId: '1', label: 'A', gross: 10, net: 9, receipts: 1 }]),
      { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'down' } },
    ])
    expect(partial.ok).toBe(true)
    if (partial.ok) {
      expect(partial.partial).toBe(true)
      expect(partial.complete).toBe(false)
    }

    const auth = mergeClerkSalesCalls([
      ok([]),
      { ok: false, kind: 'AUTH_FAILED', status: 502, body: { error: 'auth' } },
    ])
    expect(auth.ok).toBe(false)
    if (!auth.ok) expect(auth.kind).toBe('AUTH_FAILED')
  })
})

describe('mergeCoversCalls', () => {
  const ok = (
    totals: Partial<{ adultCovers: number; childCovers: number; covers: number; receipts: number; gross: number }>,
    truncated = false,
  ): CoversCallResult => ({
    ok: true,
    totals: {
      adultCovers: 0,
      childCovers: 0,
      covers: 0,
      receipts: 0,
      gross: 0,
      ...totals,
    },
    truncated,
  })

  it('sums cover totals and recomputes the ratios', () => {
    const merged = mergeCoversCalls([
      ok({ adultCovers: 10, childCovers: 2, covers: 12, receipts: 5, gross: 240 }),
      ok({ adultCovers: 8, childCovers: 0, covers: 8, receipts: 3, gross: 180 }),
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.totals).toEqual({
      key: 'TOTAL',
      label: 'Total',
      adultCovers: 18,
      childCovers: 2,
      covers: 20,
      receipts: 8,
      coversPerReceipt: 2.5,
      gross: 420,
      avgSpendPerCover: 21,
    })
    expect(merged.complete).toBe(true)
    expect(merged.calls).toBe(2)
  })

  it('keeps zero-denominator ratios null and propagates partial/truncated', () => {
    const merged = mergeCoversCalls([
      ok({ covers: 0, receipts: 0, gross: 0 }, true),
      { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'down' } },
    ])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    expect(merged.totals.coversPerReceipt).toBeNull()
    expect(merged.totals.avgSpendPerCover).toBeNull()
    expect(merged.partial).toBe(true)
    expect(merged.truncated).toBe(true)
    expect(merged.complete).toBe(false)
  })

  it('fails on an auth failure or all-failed calls', () => {
    const auth = mergeCoversCalls([
      ok({}),
      { ok: false, kind: 'AUTH_FAILED', status: 502, body: { error: 'auth' } },
    ])
    expect(auth.ok).toBe(false)
    if (!auth.ok) expect(auth.kind).toBe('AUTH_FAILED')

    const failed = mergeCoversCalls([
      { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'down' } },
    ])
    expect(failed.ok).toBe(false)
  })
})

describe('filterSwiftPosClocksByLocations', () => {
  const clocks = [
    { id: 'a', location: '1', locationName: 'AKARANA EATERY' },
    { id: 'b', location: '2', locationName: 'EVENTS' },
    { id: 'c', location: '10', locationName: '' },
    { id: 'd', location: '', locationName: 'EVENTS' },
    { id: 'e', location: '', locationName: '' },
    { id: 'f', location: '', locationName: 'UNKNOWN PLACE' },
  ]

  it('returns every clock when no location is selected', () => {
    const result = filterSwiftPosClocksByLocations(clocks, [], LOCATIONS)
    expect(result.clocks).toHaveLength(clocks.length)
    expect(result.untagged).toBe(0)
    expect(result.dropped).toBe(0)
  })

  it('keeps matching id/name clocks, keeps untagged with a count, drops other known locations', () => {
    const result = filterSwiftPosClocksByLocations(clocks, [1], LOCATIONS)
    expect(result.clocks.map((clock) => clock.id)).toEqual(['a', 'e'])
    expect(result.untagged).toBe(1)
    expect(result.dropped).toBe(4)
  })

  it('matches by location name when the selected option labels are known', () => {
    const result = filterSwiftPosClocksByLocations(clocks, ['2'], LOCATIONS)
    expect(result.clocks.map((clock) => clock.id)).toEqual(['b', 'd', 'e'])
    expect(result.untagged).toBe(1)
  })

  it('keeps name-only clocks as untagged when no selected option label is known', () => {
    const result = filterSwiftPosClocksByLocations(
      [{ id: 'x', location: '', locationName: 'SOME BAR' }],
      [1],
      [{ id: '1', name: '' }],
    )
    expect(result.clocks.map((clock) => clock.id)).toEqual(['x'])
    expect(result.untagged).toBe(1)
  })
})

describe('restrictGroupedSalesToLocations', () => {
  const rows = [
    { key: '1', label: 'MAIN BAR', gross: 100, net: 86.96, gst: 13.04, receipts: 4, qty: 8, avg: 25 },
    { key: '2', label: 'UPSTAIRS', gross: 50, net: 43.48, gst: 6.52, receipts: 2, qty: 4, avg: 25 },
    { key: '3', label: 'OUTSIDE', gross: 70, net: 60.87, gst: 9.13, receipts: 1, qty: 2, avg: 70 },
  ]
  const report = {
    rows,
    totals: { gross: 220, net: 191.31, gst: 28.69, receipts: 7, qty: 14, avg: 31.43 },
    truncated: false,
    partial: false,
    complete: true,
  }

  it('leaves rows and vendor totals untouched when no locations are configured', () => {
    const out = restrictGroupedSalesToLocations(report, [])
    expect(out.rows).toEqual(rows)
    expect(out.totals).toEqual(report.totals)
    expect(out.truncated).toBe(false)
    expect(out.partial).toBe(false)
    expect(out.complete).toBe(true)
  })

  it('drops out-of-config rows and recomputes totals from the kept rows', () => {
    const out = restrictGroupedSalesToLocations(report, ['2', '1'])
    expect(out.rows.map((row) => row.key)).toEqual(['1', '2'])
    expect(out.totals).toEqual({
      gross: 150,
      net: 130.44,
      gst: 19.56,
      receipts: 6,
      qty: 12,
      avg: 25,
    })
    expect(out.complete).toBe(true)
  })

  it('marks a truncated vendor page partial/incomplete for the configured subset', () => {
    const out = restrictGroupedSalesToLocations(
      { ...report, truncated: true, complete: false },
      ['1'],
    )
    expect(out.rows.map((row) => row.key)).toEqual(['1'])
    expect(out.truncated).toBe(true)
    expect(out.partial).toBe(true)
    expect(out.complete).toBe(false)
  })
})

describe('filterDocketsByLocations', () => {
  const dockets = [
    { transactionId: 1, locationNumber: 1 },
    { transactionId: 2, locationNumber: 2 },
    { transactionId: 3, locationNumber: null },
    { transactionId: 4 },
  ]

  it('returns every docket with no selection', () => {
    expect(filterDocketsByLocations(dockets, [])).toHaveLength(4)
  })

  it('keeps only straight dockets whose LocationNumber matches a selected location', () => {
    expect(filterDocketsByLocations(dockets, [2]).map((d) => d.transactionId)).toEqual([2])
    expect(filterDocketsByLocations(dockets, [1, 2]).map((d) => d.transactionId)).toEqual([1, 2])
  })
})

describe('mergeSwiftPosLocationOptions (#494)', () => {
  it('unions venue location lists in first-appearance order with first non-empty label winning', () => {
    expect(
      mergeSwiftPosLocationOptions([
        [
          { id: '1', name: '' },
          { id: '01', name: 'EATERY' },
          { id: '2', name: 'EVENTS' },
        ],
        [
          { id: '2', name: 'WRONG LABEL' },
          { id: '3', name: 'UPSTAIRS' },
          { id: '1', name: 'IGNORED SECOND LABEL' },
        ],
      ]),
    ).toEqual([
      { id: '1', name: 'EATERY' },
      { id: '2', name: 'EVENTS' },
      { id: '3', name: 'UPSTAIRS' },
    ])
  })

  it('skips blank ids and returns an empty list when there are no option lists', () => {
    expect(
      mergeSwiftPosLocationOptions([
        [{ id: '  ', name: 'NO ID' }, { id: '4', name: 'PATIO' }],
      ]),
    ).toEqual([{ id: '4', name: 'PATIO' }])
    expect(mergeSwiftPosLocationOptions([])).toEqual([])
  })
})
