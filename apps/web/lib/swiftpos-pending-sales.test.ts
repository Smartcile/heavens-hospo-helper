import { describe, expect, it } from 'vitest'
import {
  PENDING_SALES_FALLBACK_FRESHNESS,
  aggregatePendingSales,
  normalisePendingSales,
  normaliseSwiftPosExcludedTableNumbers,
  parseVenueExcludedTableNumbersInput,
  pendingSalesTradingDayCaption,
  pendingSalesUnavailable,
  resolvePendingSalesTradingDay,
} from '@/lib/swiftpos-pending-sales'
import type { DocketLine, KitchenDocket } from '@/lib/swiftpos-dockets'

// 14:00 on 15 Dec in Pacific/Auckland (NZDT) — trading day 2026-12-15, 06:00 start.
const NOW = new Date('2026-12-15T01:00:00Z')
const TZ = 'Pacific/Auckland'

function line(overrides: Partial<DocketLine> = {}): DocketLine {
  return {
    detailId: 1,
    addedAt: '2026-12-15 12:00:00',
    inventoryCode: 'ITEM',
    description: 'Item',
    quantity: 1,
    value: 10,
    seat: null,
    clerk: null,
    printGroup: 'BAR',
    pluText: '',
    system: false,
    instruction: false,
    ...overrides,
  }
}

function docket(overrides: Partial<KitchenDocket> = {}): KitchenDocket {
  return {
    transactionId: 9001,
    transactionKey: '9001',
    source: 'OPEN_TABLE',
    tableNumber: 12,
    tableName: '',
    booking: '',
    covers: 4,
    clerk: '7 (Jane)',
    terminal: 'BAR',
    opened: '2026-12-15 18:03:00',
    saleTotal: 100,
    locationNumber: 1,
    locationName: 'MAIN BAR',
    lines: [line({ value: 10 })],
    ...overrides,
  }
}

function aggregate(
  dockets: readonly KitchenDocket[],
  options: Parameters<typeof aggregatePendingSales>[1] = {},
) {
  return aggregatePendingSales(dockets, {
    timezone: TZ,
    tradingDayStart: '06:00',
    now: NOW,
    ...options,
  })
}

describe('excluded table number validation (#558)', () => {
  it('normalises stored values: whole positive numbers as strings, deduped and sorted', () => {
    expect(
      normaliseSwiftPosExcludedTableNumbers(['12', 3, '03', ' ', 'abc', 0, -2, 1.5, null, '10']),
    ).toEqual(['3', '10', '12'])
    expect(normaliseSwiftPosExcludedTableNumbers('nope')).toEqual([])
    expect(normaliseSwiftPosExcludedTableNumbers(undefined)).toEqual([])
  })

  it('accepts a valid list and normalises it on save', () => {
    expect(parseVenueExcludedTableNumbersInput(['10', 2, '2', '1'])).toEqual({
      ok: true,
      tableNumbers: ['1', '2', '10'],
    })
    expect(parseVenueExcludedTableNumbersInput([])).toEqual({ ok: true, tableNumbers: [] })
  })

  it('rejects non-lists and invalid table numbers strictly', () => {
    for (const bad of ['nope', null, 12, { '12': true }, ['0'], ['abc'], [''], [-2], [1.5], [true], ['1e2']]) {
      const parsed = parseVenueExcludedTableNumbersInput(bad)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) {
        expect(parsed.error).toMatch(/INVALID EXCLUDED TABLE NUMBER|MUST BE A LIST/)
      }
    }
  })
})

describe('aggregatePendingSales — today-only day-scoped pending (#628)', () => {
  it('sums only lines added on the current trading day, including carry-over tabs', () => {
    const result = aggregate([
      docket({
        transactionId: 1,
        tableNumber: 12,
        booking: 'SMITH',
        opened: '2026-12-14 22:15:00',
        saleTotal: 999,
        lines: [
          line({ addedAt: '2026-12-14 22:20:00', value: 70 }),
          line({ addedAt: '2026-12-15 12:00:00', value: 30 }),
          line({ addedAt: '2026-12-15 12:05:00', value: 20.5, instruction: true }),
        ],
      }),
      docket({
        transactionId: 2,
        tableNumber: 5,
        tableName: 'Table 5',
        opened: '2026-12-15 18:00:00',
        saleTotal: 200,
        lines: [line({ addedAt: '2026-12-15 18:01:00', value: 42.25 })],
      }),
    ])
    expect(result.available).toBe(true)
    expect(result.tradingDay).toEqual({ date: '2026-12-15', start: '06:00' })
    expect(result.total).toBe(92.75)
    expect(result.tableCount).toBe(2)
    expect(result.excludedTotal).toBe(0)
    expect(result.excludedTableCount).toBe(0)
    expect(result.tables.map((t) => t.label)).toEqual(['TABLE 12 · SMITH', 'TABLE 5'])
    expect(result.tables[0].opened).toBe('2026-12-14 22:15:00')
    // Header saleTotal is ignored — only today's lines count.
    expect(result.tables[0].todayValue).toBe(50.5)
    expect(result.tables[1].todayValue).toBe(42.25)
  })

  it('rolls over exactly at the trading-day boundary and honours a custom start', () => {
    const beforeAndAfter = aggregate([
      docket({
        lines: [
          line({ addedAt: '2026-12-15 05:59:59', value: 99 }),
          line({ addedAt: '2026-12-15 06:00:00', value: 11 }),
        ],
      }),
    ])
    expect(beforeAndAfter.total).toBe(11)
    expect(beforeAndAfter.tables[0].todayValue).toBe(11)

    const custom = aggregate(
      [
        docket({
          lines: [
            line({ addedAt: '2026-12-15 07:59:59', value: 50 }),
            line({ addedAt: '2026-12-15 08:00:00', value: 7 }),
          ],
        }),
      ],
      { tradingDayStart: '08:00' },
    )
    expect(custom.tradingDay).toEqual({ date: '2026-12-15', start: '08:00' })
    expect(custom.total).toBe(7)

    // 05:30 NZDT on 16 Dec is still the 15 Dec trading day, so early-morning
    // lines on the 16th count toward the 15 Dec trading day.
    const preBoundary = aggregate(
      [
        docket({
          lines: [
            line({ addedAt: '2026-12-15 05:00:00', value: 99 }),
            line({ addedAt: '2026-12-15 20:00:00', value: 20 }),
            line({ addedAt: '2026-12-16 05:00:00', value: 5 }),
          ],
        }),
      ],
      { now: new Date('2026-12-15T16:30:00Z') },
    )
    expect(preBoundary.tradingDay).toEqual({ date: '2026-12-15', start: '06:00' })
    expect(preBoundary.total).toBe(25)

    // 06:00 NZDT on 16 Dec starts the 16 Dec trading day — earlier lines reset.
    const atBoundary = aggregate(
      [
        docket({
          lines: [
            line({ addedAt: '2026-12-15 23:59:59', value: 30 }),
            line({ addedAt: '2026-12-16 05:59:59', value: 40 }),
            line({ addedAt: '2026-12-16 06:00:00', value: 3 }),
          ],
        }),
      ],
      { now: new Date('2026-12-15T17:00:00Z') },
    )
    expect(atBoundary.tradingDay).toEqual({ date: '2026-12-16', start: '06:00' })
    expect(atBoundary.total).toBe(3)
  })

  it('rolls the trading-day date across month/year and DST boundaries', () => {
    const newYearPre = resolvePendingSalesTradingDay({
      now: new Date('2026-12-31T16:30:00Z'), // 2027-01-01 05:30 NZDT
      timezone: TZ,
      tradingDayStart: '06:00',
    })
    expect(newYearPre).toEqual({ date: '2026-12-31', start: '06:00' })

    const newYearPost = resolvePendingSalesTradingDay({
      now: new Date('2026-12-31T17:00:00Z'), // 2027-01-01 06:00 NZDT
      timezone: TZ,
      tradingDayStart: '06:00',
    })
    expect(newYearPost).toEqual({ date: '2027-01-01', start: '06:00' })

    // NZDT starts 27 Sep 2026 at 02:00 NZST (UTC+12 → UTC+13).
    const dstPre = resolvePendingSalesTradingDay({
      now: new Date('2026-09-26T16:30:00Z'), // 2026-09-27 05:30 NZDT
      timezone: TZ,
      tradingDayStart: '06:00',
    })
    expect(dstPre).toEqual({ date: '2026-09-26', start: '06:00' })

    const dstPost = resolvePendingSalesTradingDay({
      now: new Date('2026-09-26T17:00:00Z'), // 2026-09-27 06:00 NZDT
      timezone: TZ,
      tradingDayStart: '06:00',
    })
    expect(dstPost).toEqual({ date: '2026-09-27', start: '06:00' })
  })

  it('skips invalid/missing addedAt stamps and drops tabs with no in-window lines', () => {
    const result = aggregate([
      docket({
        transactionId: 1,
        tableNumber: 1,
        opened: '2026-12-14 20:00:00',
        lines: [
          line({ addedAt: '', value: 10 }),
          line({ addedAt: 'nope', value: 10 }),
          line({ addedAt: '2026-02-30 10:00:00', value: 10 }),
          line({ addedAt: '2026-12-14 20:05:00', value: 10 }),
        ],
      }),
      docket({
        transactionId: 2,
        tableNumber: 2,
        lines: [
          line({ addedAt: '2026-12-15 12:30:00', value: 12.5 }),
          line({ addedAt: '2026-12-15T12:45:00', value: 2.5 }),
          line({ addedAt: 'bad', value: 90 }),
        ],
      }),
    ])
    expect(result.total).toBe(15)
    expect(result.tableCount).toBe(1)
    expect(result.noLocationCount).toBe(0)
    expect(result.tables.map((t) => t.tableNumber)).toEqual([2])
    expect(result.tables[0].todayValue).toBe(15)
  })

  it('counts priced modifiers, ignores zero-value instructions and nets reversals on their day', () => {
    const result = aggregate([
      docket({
        transactionId: 1,
        tableNumber: 12,
        opened: '2026-12-14 20:00:00',
        lines: [
          line({ addedAt: '2026-12-14 20:05:00', value: 100 }),
          line({ addedAt: '2026-12-15 12:00:00', value: 60 }),
          line({ addedAt: '2026-12-15 12:01:00', value: 5, instruction: true }),
          line({ addedAt: '2026-12-15 12:02:00', value: 0, instruction: true }),
        ],
        reversalLines: [
          line({ addedAt: '2026-12-15 12:10:00', quantity: -1, value: -20 }),
          line({ addedAt: '2026-12-15 12:11:00', quantity: -1, value: 10 }),
          line({ addedAt: '2026-12-14 20:30:00', quantity: -1, value: 40 }),
        ],
      }),
    ])
    expect(result.tables).toHaveLength(1)
    expect(result.tables[0].todayValue).toBe(35)
    expect(result.total).toBe(35)
  })

  it('merges split tickets at the same table and POS location once each', () => {
    const result = aggregate([
      docket({
        transactionId: 1,
        tableNumber: 12,
        opened: '2026-12-15 10:00:00',
        lines: [line({ value: 30 })],
      }),
      docket({
        transactionId: 2,
        tableNumber: 12,
        opened: '2026-12-14 23:00:00',
        lines: [
          line({ addedAt: '2026-12-14 23:05:00', value: 100 }),
          line({ addedAt: '2026-12-15 12:30:00', value: 20 }),
        ],
      }),
      docket({
        transactionId: 3,
        tableNumber: 12,
        locationNumber: 2,
        locationName: 'UPSTAIRS',
        opened: '2026-12-15 11:00:00',
        lines: [line({ value: 50 })],
      }),
    ])
    expect(result.tableCount).toBe(2)
    expect(result.total).toBe(100)
    const mainBar = result.tables.find((t) => t.locationNumber === 1)
    expect(mainBar).toMatchObject({
      todayValue: 50,
      ticketCount: 2,
      opened: '2026-12-14 23:00:00',
    })
    const upstairs = result.tables.find((t) => t.locationNumber === 2)
    expect(upstairs).toMatchObject({
      todayValue: 50,
      ticketCount: 1,
      locationName: 'UPSTAIRS',
    })
  })

  it('leaves excluded tables out of the headline total and subtotals them today-only', () => {
    const result = aggregate(
      [
        docket({
          transactionId: 1,
          tableNumber: 12,
          lines: [
            line({ addedAt: '2026-12-14 22:00:00', value: 500 }),
            line({ addedAt: '2026-12-15 12:00:00', value: 30 }),
          ],
        }),
        docket({
          transactionId: 2,
          tableNumber: 12,
          lines: [line({ addedAt: '2026-12-15 12:30:00', value: 20 })],
        }),
        docket({
          transactionId: 3,
          tableNumber: 5,
          locationNumber: 2,
          opened: '2026-12-15 12:00:00',
          lines: [line({ addedAt: '2026-12-15 12:05:00', value: 40 })],
        }),
      ],
      { excludedTableNumbers: ['12'] },
    )
    expect(result.total).toBe(40)
    expect(result.tableCount).toBe(1)
    expect(result.excludedTotal).toBe(50)
    expect(result.excludedTableCount).toBe(1)
    expect(result.excludedTableNumbers).toEqual(['12'])
    const excluded = result.tables.filter((t) => t.excluded)
    expect(excluded).toHaveLength(1)
    expect(excluded[0]).toMatchObject({ tableNumber: 12, todayValue: 50, ticketCount: 2 })
    expect(result.tables.find((t) => !t.excluded)).toMatchObject({ tableNumber: 5 })
  })

  it('scopes pending sales by POS location and counts today-only no-location rows', () => {
    const dockets = [
      docket({ transactionId: 1, tableNumber: 1, locationNumber: 1, lines: [line({ value: 100 })] }),
      docket({ transactionId: 2, tableNumber: 2, locationNumber: 2, lines: [line({ value: 50 })] }),
      docket({
        transactionId: 3,
        tableNumber: 3,
        locationNumber: null,
        locationName: null,
        lines: [line({ value: 20 })],
      }),
      docket({
        transactionId: 4,
        tableNumber: 4,
        locationNumber: null,
        locationName: null,
        opened: '2026-12-14 20:00:00',
        lines: [line({ addedAt: '2026-12-14 20:05:00', value: 99 })],
      }),
    ]
    const explicit = aggregate(dockets, {
      locationScope: { source: 'EXPLICIT', locations: [1] },
    })
    expect(explicit.total).toBe(100)
    expect(explicit.tableCount).toBe(1)
    expect(explicit.noLocationCount).toBe(1)
    expect(explicit.tables.map((t) => t.tableNumber)).toEqual([1])

    const configured = aggregate(dockets, {
      locationScope: { source: 'CONFIGURED', locations: [2] },
    })
    expect(configured.total).toBe(50)
    expect(configured.tables.map((t) => t.tableNumber)).toEqual([2])
    expect(configured.noLocationCount).toBe(1)

    const all = aggregate(dockets, {
      locationScope: { source: 'ALL', locations: [] },
    })
    expect(all.total).toBe(170)
    expect(all.tableCount).toBe(3)
    expect(all.noLocationCount).toBe(0)
    expect(all.tables.find((t) => t.tableNumber === 3)?.locationNumber).toBeNull()
  })

  it('returns an available empty block when no tab has today items', () => {
    const empty = aggregate([])
    expect(empty).toEqual({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 0,
      tableCount: 0,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers: [],
      noLocationCount: 0,
      tables: [],
    })

    const carryOverOnly = aggregate([
      docket({
        opened: '2026-12-14 20:00:00',
        lines: [line({ addedAt: '2026-12-14 20:05:00', value: 75 })],
      }),
    ])
    expect(carryOverOnly.total).toBe(0)
    expect(carryOverOnly.tableCount).toBe(0)
    expect(carryOverOnly.tables).toEqual([])
  })

  it('labels counter/table-0 tickets and keeps tickets without a table separate', () => {
    const result = aggregate([
      docket({
        transactionId: 10,
        tableNumber: 0,
        locationNumber: null,
        locationName: null,
        lines: [line({ value: 12 })],
      }),
      docket({
        transactionId: 11,
        tableNumber: 0,
        tableName: 'STAFF TAB',
        locationNumber: null,
        locationName: null,
        lines: [line({ value: 8 })],
      }),
    ])
    expect(result.total).toBe(20)
    expect(result.tables.map((t) => t.label)).toEqual(['COUNTER / TAKEAWAY', 'STAFF TAB'])
  })

  it('rounds today item sums to cents', () => {
    const result = aggregate([
      docket({
        lines: [
          line({ addedAt: '2026-12-15 12:00:00', value: 0.1 }),
          line({ addedAt: '2026-12-15 12:01:00', value: 0.2 }),
        ],
      }),
    ])
    expect(result.tables[0].todayValue).toBe(0.3)
    expect(result.total).toBe(0.3)
  })
})

describe('normalisePendingSales + pendingSalesUnavailable (#558/#628)', () => {
  it('returns null for absent or malformed blocks so legacy payloads are unchanged', () => {
    expect(normalisePendingSales(undefined)).toBeNull()
    expect(normalisePendingSales(null)).toBeNull()
    expect(normalisePendingSales('nope')).toBeNull()
    expect(normalisePendingSales({})).toBeNull()
  })

  it('normalises a serialised available block and falls back on malformed freshness/tables', () => {
    const parsed = normalisePendingSales({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: '12.346',
      tableCount: '2',
      excludedTotal: 5,
      excludedTableCount: 1,
      excludedTableNumbers: ['12', '12', 0],
      noLocationCount: 1,
      fetchedAt: '2026-12-15T01:00:00.000Z',
      freshness: { level: 'live', message: 'FRESH' },
      tables: [
        null,
        {
          transactionId: 9,
          tableKey: '1:T:5',
          tableNumber: 5,
          tableName: 'SMITH',
          label: 'TABLE 5 · SMITH',
          locationNumber: 1,
          locationName: 'MAIN BAR',
          opened: '2026-12-15 18:03:00',
          covers: 2,
          clerk: 'Jane',
          todayValue: 12.346,
          excluded: false,
          ticketCount: 2,
        },
      ],
    })
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({
      available: true,
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 12.35,
      tableCount: 2,
      excludedTotal: 5,
      excludedTableCount: 1,
      excludedTableNumbers: ['12'],
      noLocationCount: 1,
      fetchedAt: '2026-12-15T01:00:00.000Z',
      freshness: { level: 'LIVE', message: 'FRESH' },
    })
    expect(parsed?.tables).toHaveLength(1)
    expect(parsed?.tables[0]).toMatchObject({
      tableNumber: 5,
      todayValue: 12.35,
      ticketCount: 2,
      excluded: false,
    })
    expect(parsed?.error).toBeUndefined()
  })

  it('falls back to the legacy table saleTotal when todayValue is absent', () => {
    const parsed = normalisePendingSales({
      available: true,
      total: 20,
      tableCount: 1,
      tables: [
        {
          transactionId: 1,
          tableNumber: 5,
          label: 'TABLE 5',
          saleTotal: 20,
          excluded: false,
        },
        {
          transactionId: 2,
          tableNumber: 6,
          label: 'TABLE 6',
          todayValue: 30,
          saleTotal: 10,
          excluded: false,
        },
      ],
    })
    expect(parsed?.tables[0].todayValue).toBe(20)
    expect(parsed?.tables[1].todayValue).toBe(30)
  })

  it('ignores a malformed tradingDay and keeps legacy payloads without it unchanged', () => {
    const malformed = normalisePendingSales({
      available: true,
      total: 0,
      tableCount: 0,
      tables: [],
      tradingDay: { date: 'nope', start: '06:00' },
    })
    expect(malformed).not.toBeNull()
    expect(malformed?.tradingDay).toBeUndefined()

    const legacy = normalisePendingSales({
      available: true,
      total: 0,
      tableCount: 0,
      tables: [],
    })
    expect(legacy?.tradingDay).toBeUndefined()
  })

  it('uses the conservative unknown freshness marker when the block has none', () => {
    const parsed = normalisePendingSales({
      available: false,
      error: 'TABLE TRACKING FAILED',
      excludedTableNumbers: ['12'],
    })
    expect(parsed).toMatchObject({
      available: false,
      error: 'TABLE TRACKING FAILED',
      tables: [],
      total: 0,
      excludedTableNumbers: ['12'],
      freshness: PENDING_SALES_FALLBACK_FRESHNESS,
    })
  })

  it('builds a soft-fail block without inventing totals and carries the trading day', () => {
    const result = pendingSalesUnavailable({
      error: '',
      excludedTableNumbers: ['12'],
      tradingDay: { date: '2026-12-15', start: '06:00' },
    })
    expect(result).toMatchObject({
      available: false,
      error: 'TABLE TRACKING UNAVAILABLE',
      tradingDay: { date: '2026-12-15', start: '06:00' },
      total: 0,
      tableCount: 0,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers: ['12'],
      noLocationCount: 0,
      tables: [],
      fetchedAt: null,
      freshness: PENDING_SALES_FALLBACK_FRESHNESS,
    })
    expect(pendingSalesUnavailable({}).tradingDay).toBeUndefined()
  })

  it('formats the day caption only when a trading day is present', () => {
    expect(pendingSalesTradingDayCaption({ date: '2026-12-15', start: '06:00' })).toBe(
      "TODAY'S ITEMS SINCE 06:00 · TRADING DAY 2026-12-15",
    )
    expect(pendingSalesTradingDayCaption(null)).toBeNull()
    expect(pendingSalesTradingDayCaption(undefined)).toBeNull()
  })
})
