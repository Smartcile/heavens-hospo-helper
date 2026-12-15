import { describe, it, expect } from 'vitest'
import {
  DOCKET_REFRESH_DEFAULT_SECONDS,
  DOCKET_REFRESH_MAX_SECONDS,
  DOCKET_REFRESH_MIN_SECONDS,
  clampDocketRefreshSeconds,
  docketFreshness,
  docketWindow,
  normaliseDocketMinutes,
  parseDocketRefreshSeconds,
  parseKitchenDockets,
} from '@/lib/swiftpos-dockets'

describe('parseKitchenDockets', () => {
  it('reads the bare array (camelCase) with nested lines', () => {
    const dockets = parseKitchenDockets([
      {
        transactionId: 9001,
        tableNumber: 12,
        tableName: 'Table 12',
        booking: 'SMITH',
        covers: 4,
        clerk: '7 (Jane)',
        terminal: 'BAR',
        opened: '2026-10-27 18:03:12',
        lines: [
          { detailId: 1, addedAt: '2026-10-27 18:04:00', inventoryCode: 'STEAK', description: 'Steak', quantity: 2, value: 60, seat: 2, clerk: 7, printGroup: 'GRILL', pluText: 'STEAK', system: false, instruction: false },
          { detailId: 2, addedAt: '2026-10-27 18:04:00', inventoryCode: '', description: 'No sauce', quantity: 0, value: 0, seat: null, clerk: 7, printGroup: 'GRILL', pluText: '', system: false, instruction: true },
          { detailId: 3, addedAt: '2026-10-27 18:05:00', inventoryCode: 'STEAK', description: 'Steak', quantity: -1, value: -30, seat: 2, clerk: 7, printGroup: 'GRILL', pluText: 'STEAK', system: false, instruction: false },
        ],
      },
    ])
    expect(dockets).toHaveLength(1)
    expect(dockets[0]).toMatchObject({ transactionId: 9001, booking: 'SMITH', covers: 4, opened: '2026-10-27 18:03:12' })
    expect(dockets[0].lines[0]).toMatchObject({ description: 'Steak', quantity: 2, seat: 2, printGroup: 'GRILL' })
    expect(dockets[0].lines[1]).toMatchObject({ instruction: true, description: 'No sauce' })
    // The reversal is never an ordered item — it is counted for diagnostics.
    expect(dockets[0].lines).toHaveLength(2)
    expect(dockets[0].hiddenReversals).toBe(1)
  })

  it('drops negative-quantity reversal lines and a docket with only reversals', () => {
    const dockets = parseKitchenDockets([
      {
        transactionId: 10,
        lines: [{ detailId: 1, description: 'LONG BLACK', quantity: -1, value: 5 }],
      },
      {
        transactionId: 11,
        lines: [
          { detailId: 2, description: 'LONG BLACK', quantity: 1, value: 5 },
          { detailId: 3, description: 'LONG BLACK', quantity: -1, value: 5 },
        ],
      },
    ])
    expect(dockets).toHaveLength(1)
    expect(dockets[0].transactionId).toBe(11)
    expect(dockets[0].lines).toHaveLength(1)
    expect(dockets[0].hiddenReversals).toBe(1)
    expect(dockets[0].lines.every((line) => line.quantity >= 0)).toBe(true)
  })

  it('reads PascalCase and keeps unzoned timestamps as strings', () => {
    const dockets = parseKitchenDockets([
      { TransactionId: 5, TableNumber: 2, Opened: '2026-10-27 09:00:00', Lines: [{ DetailID: 9, AddedAt: '2026-10-27 09:01:00', Description: 'Beer', Qty: '2', Value: '14', Instruction: 1 }] },
    ])
    expect(dockets[0].transactionId).toBe(5)
    expect(dockets[0].opened).toBe('2026-10-27 09:00:00')
    expect(dockets[0].lines[0]).toMatchObject({ addedAt: '2026-10-27 09:01:00', quantity: 2, instruction: true })
  })

  it('tolerates missing lines and drops malformed rows', () => {
    const dockets = parseKitchenDockets([
      { transactionId: 1, tableNumber: 1 },
      { tableNumber: 3 },
      null,
      'nope',
      { transactionId: 2, lines: [null, { description: 'x' }] },
    ])
    expect(dockets.map((d) => d.transactionId)).toEqual([1, 2])
    expect(dockets[0].lines).toEqual([])
    expect(dockets[1].lines).toHaveLength(1)
  })

  it('returns an empty list for non-array payloads', () => {
    expect(parseKitchenDockets({ dockets: [] })).toEqual([])
    expect(parseKitchenDockets(null)).toEqual([])
  })
})

describe('docketWindow', () => {
  it('formats venue-local wall-clock strings and crosses midnight', () => {
    const now = Date.UTC(2026, 9, 27, 0, 30, 0) // 00:30 UTC
    expect(docketWindow(now, 'UTC', 60)).toEqual({ from: '2026-10-26 23:30', to: '2026-10-27 00:30' })
  })

  it('uses the venue timezone, not the server timezone', () => {
    const now = Date.UTC(2026, 5, 1, 0, 30, 0) // June → NZST (UTC+12)
    expect(docketWindow(now, 'Pacific/Auckland', 30)).toEqual({ from: '2026-06-01 12:00', to: '2026-06-01 12:30' })
  })

  it('returns a null from when every open line is requested', () => {
    expect(docketWindow(Date.UTC(2026, 9, 27, 3, 4, 5), 'UTC', 0)).toEqual({ from: null, to: '2026-10-27 03:04' })
  })
})

describe('normaliseDocketMinutes', () => {
  it('accepts the supported windows and falls back to 60', () => {
    expect([30, 60, 120, 0].map((n) => normaliseDocketMinutes(n))).toEqual([30, 60, 120, 0])
    expect(normaliseDocketMinutes('30')).toBe(30)
    expect(normaliseDocketMinutes('999')).toBe(60)
    expect(normaliseDocketMinutes(null)).toBe(60)
  })
})

describe('docket refresh setting (#312)', () => {
  it('defaults to 5 s and clamps stored/hand-edited values to 5–60', () => {
    expect(DOCKET_REFRESH_DEFAULT_SECONDS).toBe(5)
    expect(DOCKET_REFRESH_MIN_SECONDS).toBe(5)
    expect(DOCKET_REFRESH_MAX_SECONDS).toBe(60)
    expect(clampDocketRefreshSeconds(null)).toBe(5)
    expect(clampDocketRefreshSeconds(undefined)).toBe(5)
    expect(clampDocketRefreshSeconds('')).toBe(5)
    expect(clampDocketRefreshSeconds('abc')).toBe(5)
    expect(clampDocketRefreshSeconds(3)).toBe(5)
    expect(clampDocketRefreshSeconds(-10)).toBe(5)
    expect(clampDocketRefreshSeconds(61)).toBe(60)
    expect(clampDocketRefreshSeconds(999)).toBe(60)
    expect(clampDocketRefreshSeconds('10')).toBe(10)
    expect(clampDocketRefreshSeconds(5)).toBe(5)
    expect(clampDocketRefreshSeconds(60)).toBe(60)
  })

  it('validates PUT values: whole seconds 5–60 only', () => {
    expect(parseDocketRefreshSeconds(5)).toEqual({ ok: true, seconds: 5 })
    expect(parseDocketRefreshSeconds(60)).toEqual({ ok: true, seconds: 60 })
    expect(parseDocketRefreshSeconds('10')).toEqual({ ok: true, seconds: 10 })
    for (const invalid of [4, 61, 5.5, 'abc', '', '4', '61', null, undefined, true]) {
      const parsed = parseDocketRefreshSeconds(invalid)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) {
        expect(parsed.error).toContain('BETWEEN 5 AND 60')
      }
    }
  })
})

describe('docketFreshness (#312)', () => {
  const NOW = new Date('2026-12-15T12:00:00Z')
  const health = (sources: unknown[], overrides: Record<string, unknown> = {}) => ({
    checkedAt: '2026-12-15T11:59:00Z',
    ok: true,
    sources,
    ...overrides,
  })
  const tableTracking = (state: string, extra: Record<string, unknown> = {}) => ({
    name: 'tabletracking',
    state,
    lastSuccess: { finishedAt: '2026-12-15T11:56:00Z' },
    ...extra,
  })

  it('maps fresh → LIVE with the synced age', () => {
    const freshness = docketFreshness(health([tableTracking('fresh')]), NOW)
    expect(freshness).toMatchObject({
      level: 'LIVE',
      vendorState: 'fresh',
      checkedAt: '2026-12-15T11:59:00Z',
      lastSuccessAt: '2026-12-15T11:56:00Z',
    })
    expect(freshness.message).toBe('SYNCED 4 MIN AGO')
  })

  it('treats running as LIVE (healthy sync in progress)', () => {
    const freshness = docketFreshness(health([tableTracking('running')]), NOW)
    expect(freshness.level).toBe('LIVE')
    expect(freshness.vendorState).toBe('running')
    expect(freshness.message).toContain('SYNCING')
  })

  it('maps stale → STALE', () => {
    const freshness = docketFreshness(health([tableTracking('stale')]), NOW)
    expect(freshness.level).toBe('STALE')
    expect(freshness.message).toContain('STALE')
  })

  it('maps unknown with lastError → STALE, unknown without → UNKNOWN', () => {
    const unreadable = docketFreshness(
      health([tableTracking('unknown', { lastError: 'SQL Server unreachable' })]),
      NOW,
    )
    expect(unreadable.level).toBe('STALE')
    expect(unreadable.message).not.toContain('SQL Server unreachable')

    const neverRun = docketFreshness(health([tableTracking('unknown')]), NOW)
    expect(neverRun.level).toBe('UNKNOWN')
  })

  it('maps disabled → SNAPSHOT (mirror only)', () => {
    const freshness = docketFreshness(health([tableTracking('disabled')]), NOW)
    expect(freshness.level).toBe('SNAPSHOT')
    expect(freshness.message).toContain('MIRROR ONLY')
  })

  it('returns UNKNOWN when tabletracking is missing or health is unavailable', () => {
    for (const body of [
      null,
      undefined,
      'nope',
      { ok: true, sources: [] },
      { ok: true, sources: [{ name: 'raw', state: 'fresh' }] },
    ]) {
      const freshness = docketFreshness(body, NOW)
      expect(freshness.level).toBe('UNKNOWN')
      expect(freshness.vendorState).toBeNull()
    }
  })

  it('never uses top-level ok or another source (raw) as the dockets verdict', () => {
    // ok: false with a fresh tabletracking row is still LIVE.
    const okFalse = docketFreshness(
      health([tableTracking('fresh')], { ok: false }),
      NOW,
    )
    expect(okFalse.level).toBe('LIVE')

    // A stale raw source must not make fresh dockets stale; the reverse too.
    const staleRaw = docketFreshness(
      health([
        { name: 'raw', state: 'stale' },
        tableTracking('fresh'),
      ]),
      NOW,
    )
    expect(staleRaw.level).toBe('LIVE')
    const freshRaw = docketFreshness(
      health([
        { name: 'raw', state: 'fresh' },
        tableTracking('stale'),
      ]),
      NOW,
    )
    expect(freshRaw.level).toBe('STALE')
  })

  it('matches the tabletracking row case-insensitively and tolerates PascalCase', () => {
    const freshness = docketFreshness(
      {
        CheckedAt: '2026-12-15T11:59:00Z',
        Sources: [{ Name: 'TableTracking', State: 'Fresh', LastSuccess: { FinishedAt: '2026-12-15T11:56:00Z' } }],
      },
      NOW,
    )
    expect(freshness).toMatchObject({
      level: 'LIVE',
      vendorState: 'fresh',
      checkedAt: '2026-12-15T11:59:00Z',
      lastSuccessAt: '2026-12-15T11:56:00Z',
    })
  })
})
