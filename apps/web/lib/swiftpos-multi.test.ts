import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_MAX_REPORT_CALLS,
  buildSalesReportPlan,
  describeReportTarget,
  mapWithConcurrency,
  mergeSalesReport,
  parseLocationValues,
  parseTerminalValues,
  type SwiftPosGroupOutcome,
} from './swiftpos-multi'
import type { SwiftPosSale } from './swiftpos'

const sale = (inventoryCode: string, qty: number, gross = 0, net = 0, label = ''): SwiftPosSale => ({
  inventoryCode,
  label,
  qty,
  gross,
  net,
})

const OPTIONS = {
  locations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
  ],
  terminals: [{ id: '5', name: 'TILL 5' }],
}

describe('parseLocationValues / parseTerminalValues', () => {
  it('accepts repeated and comma-separated positive numbers, de-duplicated and sorted', () => {
    expect(parseLocationValues(['2', '1,3', ' 2 ', ''])).toEqual({ ids: [1, 2, 3], invalid: [] })
    expect(parseTerminalValues(['10'])).toEqual({ ids: [10], invalid: [] })
    expect(parseLocationValues(null)).toEqual({ ids: [], invalid: [] })
  })

  it('reports non-numeric, zero and negative values instead of silently dropping them', () => {
    expect(parseLocationValues(['MAIN', '0', '-1', '1.5', '2'])).toEqual({
      ids: [2],
      invalid: ['MAIN', '0', '-1', '1.5'],
    })
  })

  it('keeps location inside the POS short range', () => {
    expect(parseLocationValues(['32767']).ids).toEqual([32767])
    expect(parseLocationValues(['32768']).invalid).toEqual(['32768'])
    expect(parseTerminalValues(['40000']).ids).toEqual([40000])
  })
})

describe('buildSalesReportPlan', () => {
  it('is ONE all-locations call with no filter', () => {
    expect(buildSalesReportPlan([], [])).toEqual({
      ok: true,
      targets: [{ location: null, terminal: null }],
    })
  })

  it('is one call per selected location when no terminal is chosen', () => {
    expect(buildSalesReportPlan([1, 2], [])).toEqual({
      ok: true,
      targets: [
        { location: 1, terminal: null },
        { location: 2, terminal: null },
      ],
    })
  })

  it('is the cartesian product of locations and terminals', () => {
    const plan = buildSalesReportPlan([1, 2], [5, 6])
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.targets).toEqual([
      { location: 1, terminal: 5 },
      { location: 1, terminal: 6 },
      { location: 2, terminal: 5 },
      { location: 2, terminal: 6 },
    ])
  })

  it(`allows exactly ${SWIFTPOS_MAX_REPORT_CALLS} combinations`, () => {
    const plan = buildSalesReportPlan([...Array(16).keys()].map((i) => i + 1), [])
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.targets).toHaveLength(SWIFTPOS_MAX_REPORT_CALLS)
  })

  it('refuses over the cap rather than quietly dropping a location', () => {
    const plan = buildSalesReportPlan([...Array(17).keys()].map((i) => i + 1), [])
    expect(plan).toEqual({
      ok: false,
      combinations: 17,
      error: `TOO MANY LOCATION/TERMINAL COMBINATIONS (17) — NARROW THE FILTERS (MAX ${SWIFTPOS_MAX_REPORT_CALLS})`,
    })
  })

  it('fails a huge cartesian selection fast, before materialising it', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
    const plan = buildSalesReportPlan(many(500), many(500))
    expect(plan).toEqual({
      ok: false,
      combinations: 250_000,
      error: `TOO MANY LOCATION/TERMINAL COMBINATIONS (250000) — NARROW THE FILTERS (MAX ${SWIFTPOS_MAX_REPORT_CALLS})`,
    })
  })

  it('caps the repeatable-location bypass by its terminal count', () => {
    const terminals = Array.from({ length: 17 }, (_, i) => i + 1)
    expect(buildSalesReportPlan([1, 2], terminals, { repeatableLocation: true })).toMatchObject({
      ok: false,
      combinations: 17,
    })
    expect(buildSalesReportPlan([1, 2], terminals.slice(0, 16), { repeatableLocation: true })).toMatchObject({
      ok: true,
    })
  })

  it('bypasses the N-call merge when the vendor supports a repeatable location', () => {
    // One call with every location when no terminal is chosen…
    expect(
      buildSalesReportPlan([1, 2], [], { repeatableLocation: true }),
    ).toEqual({ ok: true, targets: [{ location: null, terminal: null, locations: [1, 2] }] })

    // …or one call per terminal, each carrying every location.
    expect(
      buildSalesReportPlan([1, 2], [5, 6], { repeatableLocation: true }),
    ).toEqual({
      ok: true,
      targets: [
        { location: null, terminal: 5, locations: [1, 2] },
        { location: null, terminal: 6, locations: [1, 2] },
      ],
    })
  })
})

describe('mapWithConcurrency', () => {
  it('preserves input order and never exceeds the limit', async () => {
    let active = 0
    let peak = 0
    const result = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active += 1
      peak = Math.max(peak, active)
      await Promise.resolve()
      active -= 1
      return n * 10
    })

    expect(result).toEqual([10, 20, 30, 40, 50, 60, 70])
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
  })

  it('runs every item exactly once', async () => {
    const seen: number[] = []
    await mapWithConcurrency([0, 1, 2, 3, 4], 2, async (n) => { seen.push(n) })
    expect(seen.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4])
  })

  it('returns an empty result for no items without calling fn', async () => {
    let called = false
    const result = await mapWithConcurrency([], 4, async () => { called = true })
    expect(result).toEqual([])
    expect(called).toBe(false)
  })

  it('stops starting new work after the first rejection and rethrows it', async () => {
    const started: number[] = []
    await expect(
      mapWithConcurrency([1, 2, 3, 4, 5, 6], 1, async (n) => {
        started.push(n)
        if (n === 2) throw new Error('AUTH FAILED')
        return n
      }),
    ).rejects.toThrow('AUTH FAILED')
    // With one worker the failure at 2 stops 3..6 from starting.
    expect(started).toEqual([1, 2])
  })

  it('stops starting new work at the production limit of 4', async () => {
    const started: number[] = []
    await expect(
      mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i + 1), 4, async (n) => {
        started.push(n)
        if (n === 1) throw new Error('AUTH FAILED')
        return n
      }),
    ).rejects.toThrow('AUTH FAILED')

    // Only the first batch is in flight; the rest never start.
    expect(started).toContain(1)
    expect(started.length).toBeGreaterThan(1)
    expect(started.length).toBeLessThanOrEqual(8)
    expect(started.length).toBeLessThan(20)
  })
})

describe('mergeSalesReport', () => {
  const target = (location: number | null, terminal: number | null = null) => ({ location, terminal })

  it('sums the same product code across locations into one combined line', () => {
    const results: SwiftPosGroupOutcome[] = [
      {
        target: target(1),
        sales: [sale('TAP ASAHI', 4, 40, 35, 'Asahi'), sale('BTL HEINEKEN', 2, 20, 17)],
      },
      {
        target: target(2),
        // Same code, different case — must merge, not duplicate.
        sales: [sale('tap asahi', 6, 60, 52)],
      },
    ]

    const merged = mergeSalesReport(results, OPTIONS)

    expect(merged.sales).toHaveLength(2)
    expect(merged.sales[0]).toEqual({
      inventoryCode: 'TAP ASAHI',
      label: 'Asahi',
      qty: 10,
      gross: 100,
      net: 87,
    })
    expect(merged.calls).toBe(2)
    expect(merged.partial).toBe(false)
    expect(merged.truncated).toBe(false)
    expect(merged.complete).toBe(true)
  })

  it('keeps distinct parent/instruction line context separate when present (#667)', () => {
    const merged = mergeSalesReport([
      {
        target: target(1),
        sales: [
          { ...sale('SIDE', 2), parentInventoryCode: 'PARENT A', instruction: true },
          { ...sale('SIDE', 1), parentInventoryCode: 'PARENT B', instruction: true },
          sale('SIDE', 3),
        ],
      },
    ])

    expect(merged.sales).toHaveLength(3)
    expect(merged.sales.map((row) => [row.qty, row.parentInventoryCode ?? null, row.instruction ?? null])).toEqual([
      [2, 'PARENT A', true],
      [1, 'PARENT B', true],
      [3, null, null],
    ])
  })

  it('keeps one row per call with names, totals and row counts', () => {
    const merged = mergeSalesReport(
      [
        { target: target(1, 5), sales: [sale('A', 3), sale('B', 2)] },
        { target: target(null), sales: [sale('A', 1)] },
      ],
      OPTIONS,
    )

    expect(merged.groups[0]).toMatchObject({
      label: 'MAIN BAR — TILL 5',
      locationId: 1,
      locationName: 'MAIN BAR',
      terminalId: 5,
      terminalName: 'TILL 5',
      ok: true,
      error: null,
      totalQty: 5,
      rowCount: 2,
    })
    expect(merged.groups[1]).toMatchObject({
      label: 'ALL LOCATIONS — ALL TERMINALS',
      locationId: null,
      totalQty: 1,
    })
  })

  it('never folds a failed combination into the totals', () => {
    const merged = mergeSalesReport(
      [
        { target: target(1), sales: [sale('A', 5)] },
        { target: target(2), sales: null, error: 'SwiftDOSnet returned 503 — SQL is down' },
      ],
      OPTIONS,
    )

    expect(merged.sales.map((s) => s.qty)).toEqual([5])
    expect(merged.partial).toBe(true)
    expect(merged.complete).toBe(false)
    expect(merged.groups[1]).toMatchObject({
      label: 'UPSTAIRS — ALL TERMINALS',
      ok: false,
      error: 'SwiftDOSnet returned 503 — SQL is down',
      totalQty: 0,
      rowCount: 0,
    })
  })

  it('marks an all-failed report incomplete with no sales', () => {
    const merged = mergeSalesReport([
      { target: target(1), sales: null, error: 'timeout' },
      { target: target(2), sales: null, error: 'refused' },
    ])
    expect(merged.sales).toEqual([])
    expect(merged.partial).toBe(true)
    expect(merged.complete).toBe(false)
    expect(merged.calls).toBe(2)
  })

  it('treats a truncated call as incomplete and keeps the group flag', () => {
    const merged = mergeSalesReport([
      { target: target(1), sales: [sale('A', 1)], truncated: true },
      { target: target(2), sales: [sale('B', 1)] },
    ])
    expect(merged.truncated).toBe(true)
    expect(merged.complete).toBe(false)
    expect(merged.groups[0].truncated).toBe(true)
    expect(merged.groups[1].truncated).toBe(false)
  })

  it('ignores a truncation flag on a failed call', () => {
    const merged = mergeSalesReport([{ target: target(1), sales: null, truncated: true, error: 'x' }])
    expect(merged.truncated).toBe(false)
    expect(merged.partial).toBe(true)
  })

  it('falls back to the position number when a label is unknown', () => {
    expect(describeReportTarget({
      locationId: 9,
      locationName: null,
      terminalId: 4,
      terminalName: null,
    })).toBe('LOCATION 9 — TERMINAL 4')
    expect(describeReportTarget({
      locationId: null,
      locationName: null,
      terminalId: null,
      terminalName: null,
    })).toBe('ALL LOCATIONS — ALL TERMINALS')
    // The repeatable-location future carries a joined label with no single id.
    expect(describeReportTarget({
      locationId: null,
      locationName: 'MAIN BAR + UPSTAIRS',
      terminalId: null,
      terminalName: null,
    })).toBe('MAIN BAR + UPSTAIRS — ALL TERMINALS')
  })

  it('labels a repeatable-location call with every location name', () => {
    const merged = mergeSalesReport(
      [{ target: { location: null, terminal: 5, locations: [1, 2] }, sales: [sale('A', 1)] }],
      OPTIONS,
    )
    expect(merged.groups[0].label).toBe('MAIN BAR + UPSTAIRS — TILL 5')
  })
})
