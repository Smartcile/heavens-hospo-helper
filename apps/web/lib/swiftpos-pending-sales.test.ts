import { describe, expect, it } from 'vitest'
import {
  PENDING_SALES_FALLBACK_FRESHNESS,
  PENDING_SALES_MISSING_TOTAL_ERROR,
  aggregatePendingSales,
  normalisePendingSales,
  normaliseSwiftPosExcludedTableNumbers,
  parseVenueExcludedTableNumbersInput,
  pendingSalesUnavailable,
} from '@/lib/swiftpos-pending-sales'
import type { KitchenDocket } from '@/lib/swiftpos-dockets'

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
    lines: [],
    ...overrides,
  }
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

describe('aggregatePendingSales (#558)', () => {
  it('aggregates all currently open tables including carry-overs opened earlier', () => {
    const result = aggregatePendingSales([
      docket({
        transactionId: 1,
        tableNumber: 12,
        booking: 'SMITH',
        opened: '2026-12-14 22:15:00',
        saleTotal: 120.5,
      }),
      docket({
        transactionId: 2,
        tableNumber: 5,
        tableName: 'Table 5',
        opened: '2026-12-15 18:00:00',
        saleTotal: 42.25,
      }),
    ])
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.total).toBe(162.75)
    expect(result.tableCount).toBe(2)
    expect(result.excludedTotal).toBe(0)
    expect(result.excludedTableCount).toBe(0)
    expect(result.tables.map((t) => t.label)).toEqual(['TABLE 12 · SMITH', 'TABLE 5'])
    expect(result.tables[0].opened).toBe('2026-12-14 22:15:00')
  })

  it('merges split tickets at the same table and POS location once each', () => {
    const result = aggregatePendingSales([
      docket({ transactionId: 1, tableNumber: 12, saleTotal: 30, locationNumber: 1 }),
      docket({ transactionId: 2, tableNumber: 12, saleTotal: 20, locationNumber: 1 }),
      docket({
        transactionId: 3,
        tableNumber: 12,
        saleTotal: 50,
        locationNumber: 2,
        locationName: 'UPSTAIRS',
      }),
    ])
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.tableCount).toBe(2)
    expect(result.total).toBe(100)
    const mainBar = result.tables.find((t) => t.locationNumber === 1)
    expect(mainBar).toMatchObject({ saleTotal: 50, ticketCount: 2 })
    const upstairs = result.tables.find((t) => t.locationNumber === 2)
    expect(upstairs).toMatchObject({ saleTotal: 50, ticketCount: 1, locationName: 'UPSTAIRS' })
  })

  it('leaves excluded tables out of the headline total and subtotals them by table number', () => {
    const result = aggregatePendingSales(
      [
        docket({ transactionId: 1, tableNumber: 12, saleTotal: 30, locationNumber: 1 }),
        docket({ transactionId: 2, tableNumber: 12, saleTotal: 20, locationNumber: 1 }),
        docket({ transactionId: 3, tableNumber: 5, saleTotal: 40, locationNumber: 2 }),
      ],
      { excludedTableNumbers: ['12'] },
    )
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.total).toBe(40)
    expect(result.tableCount).toBe(1)
    expect(result.excludedTotal).toBe(50)
    expect(result.excludedTableCount).toBe(1)
    expect(result.excludedTableNumbers).toEqual(['12'])
    const excluded = result.tables.filter((t) => t.excluded)
    expect(excluded).toHaveLength(1)
    expect(excluded[0]).toMatchObject({ tableNumber: 12, saleTotal: 50, ticketCount: 2 })
    expect(result.tables.find((t) => !t.excluded)).toMatchObject({ tableNumber: 5 })
  })

  it('scopes pending sales by POS location and counts no-location rows when a scope is active', () => {
    const dockets = [
      docket({ transactionId: 1, tableNumber: 1, saleTotal: 100, locationNumber: 1 }),
      docket({ transactionId: 2, tableNumber: 2, saleTotal: 50, locationNumber: 2 }),
      docket({
        transactionId: 3,
        tableNumber: 3,
        saleTotal: 20,
        locationNumber: null,
        locationName: null,
      }),
    ]
    const explicit = aggregatePendingSales(dockets, {
      locationScope: { source: 'EXPLICIT', locations: [1] },
    })
    expect(explicit.available).toBe(true)
    if (explicit.available) {
      expect(explicit.total).toBe(100)
      expect(explicit.tableCount).toBe(1)
      expect(explicit.noLocationCount).toBe(1)
      expect(explicit.tables.map((t) => t.tableNumber)).toEqual([1])
    }

    const configured = aggregatePendingSales(dockets, {
      locationScope: { source: 'CONFIGURED', locations: [2] },
    })
    expect(configured.available).toBe(true)
    if (configured.available) {
      expect(configured.total).toBe(50)
      expect(configured.tables.map((t) => t.tableNumber)).toEqual([2])
      expect(configured.noLocationCount).toBe(1)
    }

    const all = aggregatePendingSales(dockets, {
      locationScope: { source: 'ALL', locations: [] },
    })
    expect(all.available).toBe(true)
    if (all.available) {
      expect(all.total).toBe(170)
      expect(all.tableCount).toBe(3)
      expect(all.noLocationCount).toBe(0)
      expect(all.tables.find((t) => t.tableNumber === 3)?.locationNumber).toBeNull()
    }
  })

  it('fails soft when saleTotal is missing (older vendor build) but accepts a real zero', () => {
    const missing = aggregatePendingSales([docket({ saleTotal: null })])
    expect(missing).toEqual({
      available: false,
      error: PENDING_SALES_MISSING_TOTAL_ERROR,
      excludedTableNumbers: [],
    })

    const zero = aggregatePendingSales([docket({ saleTotal: 0 })])
    expect(zero.available).toBe(true)
    if (zero.available) {
      expect(zero.total).toBe(0)
      expect(zero.tableCount).toBe(1)
    }
  })

  it('returns an available empty block when there are no open tables', () => {
    const result = aggregatePendingSales([])
    expect(result).toEqual({
      available: true,
      total: 0,
      tableCount: 0,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers: [],
      noLocationCount: 0,
      tables: [],
    })
  })

  it('labels counter/table-0 tickets and keeps tickets without a table separate', () => {
    const result = aggregatePendingSales([
      docket({ transactionId: 10, tableNumber: 0, saleTotal: 12 }),
      docket({ transactionId: 11, tableNumber: 0, tableName: 'STAFF TAB', saleTotal: 8 }),
    ])
    expect(result.available).toBe(true)
    if (!result.available) return
    expect(result.total).toBe(20)
    expect(result.tables.map((t) => t.label)).toEqual(['COUNTER / TAKEAWAY', 'STAFF TAB'])
  })
})

describe('normalisePendingSales + pendingSalesUnavailable (#558)', () => {
  it('returns null for absent or malformed blocks so legacy payloads are unchanged', () => {
    expect(normalisePendingSales(undefined)).toBeNull()
    expect(normalisePendingSales(null)).toBeNull()
    expect(normalisePendingSales('nope')).toBeNull()
    expect(normalisePendingSales({})).toBeNull()
  })

  it('normalises a serialised available block and falls back on malformed freshness/tables', () => {
    const parsed = normalisePendingSales({
      available: true,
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
          saleTotal: 12.346,
          excluded: false,
          ticketCount: 2,
        },
      ],
    })
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({
      available: true,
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
      saleTotal: 12.35,
      ticketCount: 2,
      excluded: false,
    })
    expect(parsed?.error).toBeUndefined()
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

  it('builds a soft-fail block without inventing totals', () => {
    const result = pendingSalesUnavailable({
      error: '',
      excludedTableNumbers: ['12'],
    })
    expect(result).toMatchObject({
      available: false,
      error: 'TABLE TRACKING UNAVAILABLE',
      total: 0,
      tableCount: 0,
      excludedTotal: 0,
      excludedTableCount: 0,
      excludedTableNumbers: ['12'],
      tables: [],
      fetchedAt: null,
      freshness: PENDING_SALES_FALLBACK_FRESHNESS,
    })
  })
})
