import { describe, it, expect } from 'vitest'
import {
  DOCKET_REFRESH_DEFAULT_SECONDS,
  DOCKET_REFRESH_MAX_SECONDS,
  DOCKET_REFRESH_MIN_SECONDS,
  clampDocketRefreshSeconds,
  describeDocketsFreshness,
  docketFreshness,
  docketWindow,
  formatDocketAge,
  normaliseDocketMinutes,
  parseDocketRefreshSeconds,
  parseKitchenDockets,
  summariseDockets,
  wallClockMinutes,
  wallClockNow,
  type KitchenDocket,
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

function docket(
  transactionId: number,
  opened: string,
  lines: Partial<KitchenDocket['lines'][number]>[] = [],
): KitchenDocket {
  return {
    transactionId,
    tableNumber: transactionId,
    tableName: `Table ${transactionId}`,
    booking: '',
    covers: 2,
    clerk: '7',
    terminal: 'BAR',
    opened,
    lines: lines.map((line, index) => ({
      detailId: index + 1,
      addedAt: line.addedAt ?? opened,
      inventoryCode: line.inventoryCode ?? 'ITEM',
      description: line.description ?? 'Item',
      quantity: line.quantity ?? 1,
      value: 10,
      seat: null,
      clerk: null,
      printGroup: line.printGroup ?? 'GRILL',
      pluText: '',
      system: false,
      instruction: line.instruction ?? false,
    })),
  }
}

describe('wall-clock helpers', () => {
  it('formats venue-local unzoned wall-clock stamps', () => {
    const ms = Date.UTC(2026, 5, 1, 0, 30, 5) // June → NZST (UTC+12)
    expect(wallClockNow('Pacific/Auckland', ms)).toBe('2026-06-01 12:30:05')
    expect(wallClockNow('UTC', ms)).toBe('2026-06-01 00:30:05')
  })

  it('differences unzoned stamps without timezone parsing, across midnight/month boundaries', () => {
    expect(wallClockMinutes('2026-12-31 23:50:00', '2027-01-01 00:05:00')).toBe(15)
    expect(wallClockMinutes('2026-12-15 17:40:00', '2026-12-15 18:10:00')).toBe(30)
    expect(wallClockMinutes('', '2026-12-15 18:10')).toBeNull()
    expect(wallClockMinutes('2026-12-15 18:10', 'nope')).toBeNull()
    expect(wallClockMinutes('2026-12-15 18:10:00', '2026-12-15 18:05:00')).toBe(-5)
  })
})

describe('summariseDockets', () => {
  it('counts open dockets, lines, items and print groups and sorts oldest-first', () => {
    const dockets = [
      docket(20, '2026-12-15 18:00:00', [
        { printGroup: 'GRILL', addedAt: '2026-12-15 18:00:30' },
        { description: 'No sauce', quantity: 0, instruction: true, printGroup: 'GRILL' },
      ]),
      docket(10, '2026-12-15 17:30:00', [{ printGroup: 'BAR' }]),
      docket(30, '', [{ addedAt: '2026-12-15 17:45:00', printGroup: 'BAR' }, { addedAt: '2026-12-15 17:50:00' }]),
    ]
    const summary = summariseDockets(dockets, '2026-12-15 18:10:00', 2)

    expect(summary.open).toBe(3)
    expect(summary.lines).toBe(5)
    expect(summary.oldestMinutes).toBe(40)
    expect(summary.top.map((t) => t.transactionId)).toEqual([10, 30])
    expect(summary.top[0].ageMinutes).toBe(40)
    expect(summary.top[1].ageMinutes).toBe(25) // fallback to earliest line addedAt
    expect(summary.top[0]).toMatchObject({ lineCount: 1, itemCount: 1 })
    expect(summary.printGroups).toEqual([
      { name: 'GRILL', lines: 3 },
      { name: 'BAR', lines: 2 },
    ])
    const newest = summariseDockets(dockets, '2026-12-15 18:10:00').top[2]
    expect(newest.transactionId).toBe(20)
    expect(newest.itemCount).toBe(1)
    expect(newest.lineCount).toBe(2)
  })

  it('clamps negative ages at 0 and leaves blank/invalid timestamps null (sorted last)', () => {
    const summary = summariseDockets(
      [
        docket(1, '2026-12-15 18:20:00'), // ahead of nowStamp
        docket(2, ''),
        docket(3, 'not a time'),
      ],
      '2026-12-15 18:10:00',
    )
    expect(summary.oldestMinutes).toBe(0)
    expect(summary.top.map((t) => t.transactionId)).toEqual([1, 2, 3])
    expect(summary.top[0].ageMinutes).toBe(0)
    expect(summary.top[1].ageMinutes).toBeNull()
    expect(summary.top[2].ageMinutes).toBeNull()
  })

  it('returns null ages for an empty list or bad nowStamp', () => {
    expect(summariseDockets([], '2026-12-15 18:10:00')).toMatchObject({
      open: 0,
      lines: 0,
      oldestMinutes: null,
      top: [],
      printGroups: [],
    })
    const badNow = summariseDockets([docket(1, '2026-12-15 18:00:00')], 'invalid')
    expect(badNow.top[0].ageMinutes).toBeNull()
  })

  it('handles midnight and year boundaries', () => {
    const summary = summariseDockets(
      [docket(1, '2026-12-31 23:50:00')],
      '2027-01-01 00:05:00',
    )
    expect(summary.oldestMinutes).toBe(15)
  })
})

describe('formatDocketAge', () => {
  it('formats minutes and hours, and a dash for null', () => {
    expect(formatDocketAge(null)).toBe('—')
    expect(formatDocketAge(-5)).toBe('0 MIN')
    expect(formatDocketAge(12)).toBe('12 MIN')
    expect(formatDocketAge(60)).toBe('1H')
    expect(formatDocketAge(65)).toBe('1H 05M')
  })
})

describe('describeDocketsFreshness', () => {
  it('falls back to LAST FETCHED HH:mm (never LIVE) when freshness fields are absent', () => {
    const freshness = describeDocketsFreshness(
      { fetchedAt: '2026-12-15T08:05:00Z', generatedAt: '2026-12-15T08:00:00Z' },
      'Pacific/Auckland',
    )
    expect(freshness).toEqual({
      kind: 'LAST_FETCHED',
      label: 'LAST FETCHED 21:05',
      warning: false,
    })
    expect(freshness.label).not.toContain('LIVE')
    expect(
      describeDocketsFreshness({ generatedAt: '2026-12-15T08:05:00Z' }, 'UTC'),
    ).toEqual({ kind: 'LAST_FETCHED', label: 'LAST FETCHED 08:05', warning: false })
    expect(describeDocketsFreshness({ generatedAt: '' })).toEqual({
      kind: 'LAST_FETCHED',
      label: 'LAST FETCHED —',
      warning: false,
    })
  })

  it('maps the #312 freshness marker levels to LIVE / SNAPSHOT / STALE / UNKNOWN badges', () => {
    const marker = (level: string, extra: Record<string, unknown> = {}) => ({
      freshness: {
        level,
        vendorState: 'fresh',
        checkedAt: '2026-12-15T11:59:00Z',
        lastSuccessAt: '2026-12-15T11:56:00Z',
        message: 'SYNCED 4 MIN AGO',
        ...extra,
      },
      fetchedAt: '2026-12-15T11:59:00Z',
    })
    expect(describeDocketsFreshness(marker('LIVE'))).toEqual({
      kind: 'LIVE',
      label: 'LIVE',
      warning: false,
    })
    expect(describeDocketsFreshness(marker('SNAPSHOT'))).toEqual({
      kind: 'SNAPSHOT',
      label: 'SNAPSHOT',
      warning: true,
    })
    expect(describeDocketsFreshness(marker('STALE'))).toEqual({
      kind: 'STALE',
      label: 'STALE',
      warning: true,
    })
    expect(describeDocketsFreshness(marker('UNKNOWN'))).toEqual({
      kind: 'UNKNOWN',
      label: 'UNKNOWN',
      warning: true,
    })
    // Unreadable marker object is still never treated as live.
    expect(describeDocketsFreshness({ freshness: {} })).toEqual({
      kind: 'UNKNOWN',
      label: 'UNKNOWN',
      warning: true,
    })
  })

  it('still tolerates legacy string/shape freshness values', () => {
    expect(describeDocketsFreshness({ freshness: 'live' })).toEqual({
      kind: 'LIVE',
      label: 'LIVE',
      warning: false,
    })
    expect(describeDocketsFreshness({ freshness: { mode: 'stale' } })).toEqual({
      kind: 'STALE',
      label: 'STALE',
      warning: true,
    })
    expect(describeDocketsFreshness({ freshness: 'nonsense', generatedAt: '' })).toEqual({
      kind: 'LAST_FETCHED',
      label: 'LAST FETCHED —',
      warning: false,
    })
  })
})
