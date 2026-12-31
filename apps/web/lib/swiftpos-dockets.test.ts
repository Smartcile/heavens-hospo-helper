import { describe, it, expect } from 'vitest'
import {
  DOCKET_ALL_STATIONS,
  DOCKET_LINE_KEY_MAX_LENGTH,
  DOCKET_LINE_STATE_RETENTION_DAYS,
  DOCKET_REFRESH_DEFAULT_SECONDS,
  DOCKET_REFRESH_MAX_SECONDS,
  DOCKET_REFRESH_MIN_SECONDS,
  DOCKET_TRANSACTION_ID_MAX_LENGTH,
  DOCKET_UNSTATIONED,
  PAID_DOCKETS_DEADLINE_MS,
  PAID_DOCKETS_MAX_PAGES,
  STRAIGHT_DOCKET_ALL_LINES_HOURS,
  STRAIGHT_DOCKET_LABEL,
  annotateDocketInstructionLines,
  clampDocketRefreshSeconds,
  describeDocketsFreshness,
  docketCourseSections,
  docketDishInstructionAllergens,
  docketFreshness,
  docketLineKey,
  docketLineMatchesStation,
  docketLocationLabel,
  docketLocationOptions,
  docketMatchesStation,
  docketSourceOf,
  docketSplitHints,
  docketStateKey,
  docketStationMatches,
  docketStations,
  docketTicketKey,
  docketTicketLabel,
  docketTransactionKey,
  docketWindow,
  filterDocketsByBoardLocation,
  formatDocketAge,
  isDocketLineHeld,
  isDocketLineWaitingTooLong,
  isDocketTicketDone,
  isDocketTicketHeld,
  matchesDocketTicketFilter,
  normaliseDocketMinutes,
  normaliseWallClock,
  paidDocketWindow,
  parseDocketRefreshSeconds,
  parseKitchenDockets,
  parsePaidDockets,
  parsePaidDocketsPage,
  parsePaidReceipt,
  shouldHideStraightDocket,
  sortDocketsOldestFirst,
  summariseDockets,
  wallClockMinutes,
  wallClockNow,
  type DocketLine,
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
    // The reversal is never an ordered item — it is counted for diagnostics
    // and retained additively for day-scoped pending sales (#628).
    expect(dockets[0].lines).toHaveLength(2)
    expect(dockets[0].hiddenReversals).toBe(1)
    expect(dockets[0].reversalLines).toHaveLength(1)
    expect(dockets[0].reversalLines?.[0]).toMatchObject({
      addedAt: '2026-10-27 18:05:00',
      quantity: -1,
      value: -30,
      description: 'Steak',
    })
  })

  it('keeps open-sale saleTotal and location fields, distinguishing 0 from missing (#558)', () => {
    const dockets = parseKitchenDockets([
      {
        transactionId: 1,
        tableNumber: 12,
        saleTotal: 87.5,
        locationNumber: 2,
        locationName: 'UPSTAIRS',
        lines: [],
      },
      {
        TransactionId: 2,
        TableNumber: 5,
        SaleTotal: 0,
        LocationNumber: 1,
        LocationName: 'MAIN BAR',
        Lines: [],
      },
      {
        transactionId: 3,
        tableNumber: 7,
        lines: [],
      },
    ])
    expect(dockets).toHaveLength(3)
    expect(dockets[0]).toMatchObject({
      saleTotal: 87.5,
      locationNumber: 2,
      locationName: 'UPSTAIRS',
    })
    expect(dockets[1]).toMatchObject({
      saleTotal: 0,
      locationNumber: 1,
      locationName: 'MAIN BAR',
    })
    // Missing fields stay null — never coerced to 0 / a location.
    expect(dockets[2].saleTotal).toBeNull()
    expect(dockets[2].locationNumber).toBeNull()
    expect(dockets[2].locationName).toBeNull()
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
    expect(dockets[0].reversalLines).toHaveLength(1)
    expect(dockets[0].reversalLines?.[0]).toMatchObject({ quantity: -1, value: 5 })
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
    expect(dockets[0].reversalLines).toBeUndefined()
    expect(dockets[1].lines).toHaveLength(1)
  })

  it('returns an empty list for non-array payloads', () => {
    expect(parseKitchenDockets({ dockets: [] })).toEqual([])
    expect(parseKitchenDockets(null)).toEqual([])
  })

  it('keeps the exact quoted string transactionKey for >2^53 ids while transactionId stays numeric', () => {
    const bigId = '9223372036854775807'
    const dockets = parseKitchenDockets([
      {
        transactionId: bigId,
        tableNumber: 7,
        lines: [
          {
            detailId: 1,
            addedAt: '2026-10-27 18:04:00',
            description: 'STEAK',
            quantity: 1,
          },
        ],
      },
    ])
    expect(dockets).toHaveLength(1)
    expect(dockets[0].transactionKey).toBe(bigId)
    expect(typeof dockets[0].transactionId).toBe('number')
    expect(dockets[0].transactionId).toBe(Number(bigId))
  })
})

describe('docket KVS hardening constants (#415)', () => {
  it('locks the paid page cap/deadline and PATCH key caps / retention', () => {
    expect(PAID_DOCKETS_MAX_PAGES).toBe(5)
    expect(PAID_DOCKETS_DEADLINE_MS).toBeGreaterThanOrEqual(8000)
    expect(PAID_DOCKETS_DEADLINE_MS).toBeLessThanOrEqual(10000)
    expect(DOCKET_TRANSACTION_ID_MAX_LENGTH).toBe(64)
    expect(DOCKET_LINE_KEY_MAX_LENGTH).toBe(32)
    expect(DOCKET_LINE_STATE_RETENTION_DAYS).toBe(7)
  })
})

describe('sortDocketsOldestFirst (#415 item 7)', () => {
  it('merges open and straight tickets oldest-first by anchor, invalid last, stable tiebreak', () => {
    const openNewer = docket(11, '2026-12-15 18:00:00')
    const straightOlder = {
      ...docket(22, '2026-12-15 17:30:00'),
      source: 'STRAIGHT' as const,
      transactionKey: '22',
    }
    const fallback = docket(33, '', [{ addedAt: '2026-12-15 17:45:00' }])
    const invalid = docket(44, 'not a time')
    // Same anchor as the straight ticket: OPEN_TABLE sorts before STRAIGHT.
    const openSameAnchor = docket(10, '2026-12-15 17:30:00')
    const sorted = sortDocketsOldestFirst([
      openNewer,
      straightOlder,
      fallback,
      invalid,
      openSameAnchor,
    ])
    expect(sorted.map((d) => d.transactionId)).toEqual([10, 22, 33, 11, 44])
  })

  it('does not parse unzoned wall-clock stamps with new Date()', () => {
    const a = docket(1, '2026-12-15 23:50:00')
    const b = docket(2, '2026-12-16 00:10:00')
    expect(sortDocketsOldestFirst([b, a]).map((d) => d.transactionId)).toEqual([1, 2])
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
      ...(line.status !== undefined ? { status: line.status } : {}),
      ...(line.statusAt !== undefined ? { statusAt: line.statusAt } : {}),
      ...(line.statusByName !== undefined ? { statusByName: line.statusByName } : {}),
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

describe('paid dockets parsing + normalisation (#396)', () => {
  it('parses the camelCase envelope, receipt and lines into straight tickets', () => {
    const page = parsePaidDocketsPage({
      page: 1,
      pageSize: 100,
      total: 1,
      totalPages: 1,
      hasMore: false,
      clearedBefore: '2026-12-16T09:00:00.123',
      includeCleared: false,
      source: 'sqlserver',
      rows: [
        {
          transactionNumber: 123456789012,
          receiptNumber: 12,
          tableNumber: 0,
          receiptDateTime: '2026-12-16T09:05:00',
          saleTotal: 12.5,
          saleCompleted: '2026-12-16T09:06:00',
          opened: '2026-12-16T09:03:00',
          clerkName: 'JANE',
          terminalName: 'REG 1',
          adultCovers: 0,
          childCovers: 0,
          lines: [
            {
              transactionNumber: 123456789012,
              lineCounter: 1,
              inventoryCode: 'COFFEE',
              description: 'FLAT WHITE',
              quantity: 2,
              salesInc: 12,
              printGroupDescription: 'DRINKS',
              soldDateTime: '2026-12-16T09:04:30',
              stringValue: 'M',
            },
            {
              lineCounter: 2,
              inventoryCode: 'COFFEE',
              description: 'FLAT WHITE',
              quantity: -1,
              salesInc: -6,
              printGroupDescription: 'DRINKS',
            },
          ],
        },
      ],
    })

    expect(page.clearedBefore).toBe('2026-12-16 09:00:00')
    expect(page.hasMore).toBe(false)
    expect(page.total).toBe(1)
    expect(page.rows).toHaveLength(1)
    const receipt = page.rows[0]
    expect(receipt).toMatchObject({
      transactionId: 123456789012,
      transactionKey: '123456789012',
      source: 'STRAIGHT',
      tableNumber: 0,
      receiptNumber: 12,
      covers: 0,
      clerk: 'JANE',
      terminal: 'REG 1',
      opened: '2026-12-16 09:03:00',
      saleCompleted: '2026-12-16 09:06:00',
      hiddenReversals: 1,
    })
    expect(receipt.lines).toHaveLength(1)
    expect(receipt.lines[0]).toMatchObject({
      detailId: 1,
      lineKey: '1',
      addedAt: '2026-12-16 09:04:30',
      inventoryCode: 'COFFEE',
      description: 'FLAT WHITE',
      quantity: 2,
      value: 12,
      printGroup: 'DRINKS',
      pluText: 'M',
      instruction: false,
    })
    expect(parsePaidDockets({ rows: [] })).toEqual([])
  })

  it('tolerates PascalCase fields and falls back to receipt/line timestamps', () => {
    const receipt = parsePaidReceipt({
      TransactionNumber: '9223372036854775807',
      ReceiptNumber: 7,
      TableNumber: 0,
      ReceiptDateTime: '2026-12-16T10:15:00',
      SaleTotal: 6,
      SaleCompleted: '2026-12-16T10:16:00',
      ClerkNumber: 3,
      RegisterId: 2,
      Lines: [
        {
          LineCounter: 4,
          InventoryCode: 'TEA',
          Description: 'TEA',
          Quantity: 1,
          SalesInc: 6,
          PrintGroupDescription: 'DRINKS',
        },
      ],
    })

    expect(receipt).toMatchObject({
      transactionId: 9223372036854775807,
      transactionKey: '9223372036854775807',
      source: 'STRAIGHT',
      receiptNumber: 7,
      clerk: '3',
      terminal: '2',
      opened: '2026-12-16 10:15:00',
      saleCompleted: '2026-12-16 10:16:00',
    })
    expect(receipt?.lines[0]).toMatchObject({
      lineKey: '4',
      detailId: 4,
      addedAt: '2026-12-16 10:15:00',
      printGroup: 'DRINKS',
    })
  })

  it('drops refunds, negative-qty-only receipts and receipts with no lines', () => {
    const rows = parsePaidDocketsPage({
      rows: [
        {
          transactionNumber: 1,
          saleTotal: -5,
          lines: [{ lineCounter: 1, inventoryCode: 'COFFEE', description: 'COFFEE', quantity: 1 }],
        },
        {
          transactionNumber: 2,
          lines: [{ lineCounter: 1, inventoryCode: 'COFFEE', description: 'COFFEE', quantity: -1 }],
        },
        { transactionNumber: 3, lines: [] },
        { transactionNumber: 4 },
        { transactionNumber: 5, lines: [{ lineCounter: 1, inventoryCode: 'TEA', description: 'TEA', quantity: 1 }] },
      ],
    }).rows
    expect(rows.map((row) => row.transactionKey)).toEqual(['5'])
  })

  it('handles bare arrays and malformed payloads tolerantly', () => {
    const rows = parsePaidDockets([
      { transactionNumber: 10, lines: [{ lineCounter: 1, description: 'COFFEE', quantity: 1 }] },
      null,
      'nope',
      { lines: [] },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].transactionKey).toBe('10')
    expect(parsePaidDocketsPage(null)).toMatchObject({
      rows: [],
      clearedBefore: null,
      page: 1,
      hasMore: false,
    })
    expect(parsePaidDocketsPage('nope').rows).toEqual([])
  })

  it('infers hasMore/total metadata when the envelope omits it', () => {
    const page = parsePaidDocketsPage({
      rows: [
        { transactionNumber: 1, lines: [{ lineCounter: 1, description: 'A', quantity: 1 }] },
        { transactionNumber: 2, lines: [{ lineCounter: 1, description: 'B', quantity: 1 }] },
      ],
    })
    expect(page.total).toBe(2)
    expect(page.pageSize).toBe(2)
    expect(page.hasMore).toBe(false)
  })

  it('normalises wall-clock stamps without timezone parsing', () => {
    expect(normaliseWallClock('2026-12-16T09:05:00.123')).toBe('2026-12-16 09:05:00')
    expect(normaliseWallClock('2026-12-16 09:05')).toBe('2026-12-16 09:05:00')
    expect(normaliseWallClock('')).toBe('')
    expect(normaliseWallClock(null)).toBe('')
    expect(normaliseWallClock('not a time')).toBe('not a time')
  })
})

describe('paid docket window + ticket helpers (#396)', () => {
  it('caps ALL LINES for paid receipts to a rolling 24 h', () => {
    expect(STRAIGHT_DOCKET_ALL_LINES_HOURS).toBe(24)
    const now = Date.UTC(2026, 11, 16, 12, 0, 0)
    expect(paidDocketWindow(now, 'UTC', 60)).toEqual({
      from: '2026-12-16 11:00',
      to: '2026-12-16 12:00',
    })
    expect(paidDocketWindow(now, 'UTC', 0)).toEqual({
      from: '2026-12-15 12:00',
      to: '2026-12-16 12:00',
    })
    // Open-table dockets keep from: null for ALL LINES.
    expect(docketWindow(now, 'UTC', 0)).toEqual({ from: null, to: '2026-12-16 12:00' })
  })

  it('labels straight / table-0 tickets COUNTER / TAKEAWAY and leaves open tables alone', () => {
    expect(STRAIGHT_DOCKET_LABEL).toBe('COUNTER / TAKEAWAY')
    expect(
      docketTicketLabel({ source: 'STRAIGHT', tableNumber: 0, tableName: 'x', booking: 'y' }),
    ).toBe('COUNTER / TAKEAWAY')
    expect(
      docketTicketLabel({ source: undefined, tableNumber: 0, tableName: '', booking: '' }),
    ).toBe('COUNTER / TAKEAWAY')
    expect(
      docketTicketLabel({ source: 'OPEN_TABLE', tableNumber: 12, tableName: 'Table 12', booking: 'SMITH' }),
    ).toBe('SMITH')
    expect(
      docketTicketLabel({ source: 'OPEN_TABLE', tableNumber: 12, tableName: 'Table 12', booking: '' }),
    ).toBe('Table 12')
    expect(
      docketTicketLabel({ source: 'OPEN_TABLE', tableNumber: 3, tableName: '', booking: '' }),
    ).toBe('TABLE 3')
  })

  it('treats table-0 legacy payloads as straight and derives state keys', () => {
    expect(docketSourceOf({ source: 'STRAIGHT' })).toBe('STRAIGHT')
    expect(docketSourceOf({ source: 'OPEN_TABLE', tableNumber: 0 })).toBe('OPEN_TABLE')
    expect(docketSourceOf({ tableNumber: 0 })).toBe('STRAIGHT')
    expect(docketSourceOf({ tableNumber: 9 })).toBe('OPEN_TABLE')
    expect(docketTransactionKey({ transactionId: 9001 })).toBe('9001')
    expect(docketTransactionKey({ transactionId: 1, transactionKey: ' 9223372036854775807 ' })).toBe(
      '9223372036854775807',
    )
    expect(docketLineKey({ detailId: 3 })).toBe('3')
    expect(docketLineKey({ detailId: 3, lineKey: ' 7 ' })).toBe('7')
    expect(docketStateKey('STRAIGHT', '501', '2')).toBe('STRAIGHT:501:2')
  })

  function ticket(lines: Partial<KitchenDocket['lines'][number]>[]): KitchenDocket {
    return docket(1, '2026-12-16 10:00:00', lines)
  }

  it('hides a straight ticket once every dish line is SERVED (instructions ignored)', () => {
    expect(
      shouldHideStraightDocket(
        ticket([
          { status: 'SERVED' },
          { instruction: true, quantity: 0, status: 'PENDING' },
        ]),
      ),
    ).toBe(true)
    expect(
      shouldHideStraightDocket(ticket([{ status: 'READY' }])),
    ).toBe(false)
    expect(shouldHideStraightDocket(ticket([]))).toBe(true)
    expect(shouldHideStraightDocket(ticket([{ instruction: true, quantity: 0 }]))).toBe(true)
    expect(isDocketTicketDone(ticket([{ status: 'SERVED' }]))).toBe(true)
    expect(isDocketTicketDone(ticket([{ status: 'SERVED' }, { status: 'READY' }]))).toBe(false)
    expect(isDocketTicketDone(ticket([]))).toBe(false)
  })

  it('filters tickets by ALL/OPEN/DONE and by station with UNSTATIONED', () => {
    const done = ticket([{ status: 'SERVED', printGroup: 'GRILL' }])
    const open = ticket([{ status: 'COOKING', printGroup: 'BAR' }])
    const blank = ticket([{ status: 'PENDING', printGroup: '  ' }])
    expect(matchesDocketTicketFilter(done, 'ALL')).toBe(true)
    expect(matchesDocketTicketFilter(done, 'DONE')).toBe(true)
    expect(matchesDocketTicketFilter(done, 'OPEN')).toBe(false)
    expect(matchesDocketTicketFilter(open, 'OPEN')).toBe(true)

    expect(docketStations([done, open, blank])).toEqual([
      { value: DOCKET_ALL_STATIONS, label: 'ALL STATIONS' },
      { value: 'BAR', label: 'BAR' },
      { value: 'GRILL', label: 'GRILL' },
      { value: DOCKET_UNSTATIONED, label: 'UNSTATIONED' },
    ])
    expect(docketMatchesStation(open, 'bar')).toBe(true)
    expect(docketMatchesStation(open, DOCKET_UNSTATIONED)).toBe(false)
    expect(docketMatchesStation(blank, DOCKET_UNSTATIONED)).toBe(true)
    expect(docketMatchesStation(open, DOCKET_ALL_STATIONS)).toBe(true)
  })
})

describe('paid-dockets §5.6 raw-line filtering + envelope verification', () => {
  const CONTRACT_PAID_DOCKET = {
    page: 1,
    pageSize: 100,
    total: 1,
    totalValue: 22.0,
    totalPages: 1,
    hasMore: false,
    clearedBefore: null,
    includeCleared: false,
    source: 'sqlserver',
    rows: [
      {
        transactionNumber: 455321,
        registerId: 2,
        receiptNumber: 77891,
        locationNumber: 1,
        venueId: 1,
        receiptDateTime: '2026-11-30T18:02:11',
        clerkNumber: 17,
        clerkName: 'Jane Doe',
        terminalName: 'Bar 1',
        memberNumber: 0,
        memberName: null,
        saleTotal: 22.0,
        saleTotalEx: 20.0,
        taxTotal: 2.0,
        totalCost: 7.2,
        tableNumber: 0,
        saleType: 0,
        orderTypeId: 0,
        adultCovers: 0,
        childCovers: 0,
        tableName: null,
        tableDisplay: null,
        saleStart: null,
        paymentStart: null,
        saleCompleted: null,
        opened: '2026-11-30T18:02:11',
        openedFrom: 'receipt',
        splitCovers: null,
        lines: [
          // Shuffled on purpose — `lines` order is not guaranteed (§5.6).
          {
            lineCounter: 12,
            inventoryCode: 'SIDE-MAYO',
            description: 'Mayo',
            quantity: 1,
            salesInc: 0,
            printGroupNumber: 0,
            printGroupDescription: 'Modifiers',
            soldDateTime: '2026-11-30T18:02:11',
          },
          {
            lineCounter: 1,
            inventoryCode: 'PIZZA-MARG',
            description: 'Margherita',
            quantity: 1,
            salesInc: 22.0,
            printGroupNumber: 4,
            printGroupDescription: 'Pizzas',
            categoryDescription: 'Pizzas',
            stringPlu: 0,
            stringValue: null,
            soldDateTime: '2026-11-30T18:02:11',
          },
          {
            lineCounter: 2,
            inventoryCode: 'ØCOMMENTS',
            description: 'COMMENTS',
            quantity: 1,
            salesInc: 0,
            printGroupNumber: null,
            stringValue: 'Table 4',
          },
          {
            lineCounter: 3,
            inventoryCode: 'PIZZA-MARG',
            description: '[CLEARED] Margherita',
            quantity: 1,
            salesInc: 22.0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 4,
            inventoryCode: 'PIZZA-MARG',
            description: 'Margherita',
            quantity: 0,
            salesInc: 22.0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 5,
            inventoryCode: 'CREW',
            description: 'Cleared 1 Item.',
            quantity: 1,
            salesInc: 0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 6,
            inventoryCode: 'CREW',
            description: 'Item moved to Table 4',
            quantity: 1,
            salesInc: 0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 7,
            inventoryCode: 'CREW',
            description: 'Transfer from Table 2',
            quantity: 1,
            salesInc: 0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 8,
            inventoryCode: 'DISC-10',
            description: '10% Discount',
            quantity: 1,
            salesInc: -2.0,
            printGroupNumber: null,
          },
          {
            lineCounter: 10,
            inventoryCode: 'DISC-BILL',
            description: 'Bill discount',
            quantity: 0,
            salesInc: -5.0,
            printGroupNumber: null,
          },
          {
            lineCounter: 11,
            inventoryCode: 'PIZZA-MARG',
            description: 'Margherita',
            quantity: -1,
            salesInc: -22.0,
            printGroupNumber: 4,
          },
          {
            lineCounter: 9,
            inventoryCode: 'COFFEE',
            description: 'Coffee',
            quantity: 1,
            salesInc: 5.0,
            printGroupNumber: 10,
            printGroupDescription: 'Coffee',
            soldDateTime: '2026-11-30T18:02:12',
          },
        ],
        tenders: [
          {
            transactionNumber: 455321,
            mediaType: 1,
            mediaDescription: 'CASH',
            amount: 22.0,
            accountNumber: 0,
            cardPrefix: null,
            externalId: null,
          },
        ],
      },
    ],
  }

  it('filters system/cleared/discount/reversal rows, keeps modifiers as instructions and sorts by lineCounter', () => {
    const page = parsePaidDocketsPage(CONTRACT_PAID_DOCKET)
    expect(page).toMatchObject({
      page: 1,
      pageSize: 100,
      total: 1,
      totalValue: 22,
      totalPages: 1,
      hasMore: false,
      clearedBefore: null,
    })
    expect(page.rows).toHaveLength(1)
    const receipt = page.rows[0]
    expect(receipt).toMatchObject({
      transactionId: 455321,
      transactionKey: '455321',
      source: 'STRAIGHT',
      tableNumber: 0,
      receiptNumber: 77891,
      locationNumber: 1,
      clerk: 'Jane Doe',
      terminal: 'Bar 1',
      opened: '2026-11-30 18:02:11',
      saleCompleted: null,
      hiddenReversals: 1,
    })
    expect(
      receipt.lines.map((line) => [line.lineKey, line.description, line.instruction]),
    ).toEqual([
      ['1', 'Margherita', false],
      ['9', 'Coffee', false],
      ['12', 'Mayo', true],
    ])
    expect(receipt.lines[0]).toMatchObject({
      addedAt: '2026-11-30 18:02:11',
      printGroup: 'Pizzas',
      system: false,
    })
    expect(receipt.lines[1].addedAt).toBe('2026-11-30 18:02:12')
    // No raw filtered text ever reaches the parsed receipt lines.
    const rendered = receipt.lines.map((line) => `${line.inventoryCode} ${line.description}`).join('|')
    expect(rendered).not.toContain('COMMENTS')
    expect(rendered).not.toContain('CLEARED')
    expect(rendered).not.toContain('Item moved')
    expect(rendered).not.toContain('Transfer')
    expect(rendered).not.toContain('discount')
  })

  it('drops a receipt left with no dish/modifier lines after filtering raw journal rows', () => {
    expect(
      parsePaidReceipt({
        transactionNumber: 701,
        lines: [
          { lineCounter: 1, inventoryCode: 'ØCOMMENTS', description: 'COMMENTS', quantity: 1, salesInc: 0 },
          { lineCounter: 2, inventoryCode: 'STEAK', description: '[CLEARED] STEAK', quantity: 1, salesInc: 30, printGroupNumber: 4 },
          { lineCounter: 3, inventoryCode: 'STEAK', description: 'STEAK', quantity: 0, salesInc: 30, printGroupNumber: 4 },
          { lineCounter: 4, inventoryCode: 'DISC', description: 'Discount', quantity: 1, salesInc: -3, printGroupNumber: null },
        ],
      }),
    ).toBeNull()
  })

  it('keeps original order for duplicate or missing lineCounters and falls back to index + 1', () => {
    const receipt = parsePaidReceipt({
      transactionNumber: 600,
      lines: [
        { lineCounter: 5, inventoryCode: 'B', description: 'B', quantity: 1, printGroupNumber: 4 },
        { inventoryCode: 'A', description: 'A', quantity: 1, printGroupNumber: 4 },
        { lineCounter: 5, inventoryCode: 'C', description: 'C', quantity: 1, printGroupNumber: 4 },
      ],
    })
    expect(receipt?.lines.map((line) => [line.description, line.lineKey])).toEqual([
      ['A', '2'],
      ['B', '5'],
      ['C', '5'],
    ])
  })

  it('reads totalValue (including 0/null) and effective pageSize and tolerates a page beyond the last', () => {
    const beyond = parsePaidDocketsPage({
      page: 4,
      pageSize: 50,
      total: 201,
      totalValue: 4218240.5,
      totalPages: 5,
      hasMore: false,
      clearedBefore: '2026-11-30T18:02:11',
      rows: [],
    })
    expect(beyond).toEqual({
      rows: [],
      clearedBefore: '2026-11-30 18:02:11',
      page: 4,
      pageSize: 50,
      total: 201,
      totalValue: 4218240.5,
      totalPages: 5,
      hasMore: false,
    })
    expect(
      parsePaidDocketsPage({
        page: 1,
        pageSize: 100,
        total: 0,
        totalValue: 0,
        totalPages: 0,
        hasMore: false,
        rows: [],
      }).totalValue,
    ).toBe(0)
    expect(parsePaidDocketsPage({ rows: [], page: 1 }).totalValue).toBeNull()

    const clamped = parsePaidDocketsPage({
      page: 1,
      pageSize: 5000,
      total: 12000,
      hasMore: true,
      rows: [
        {
          transactionNumber: 1,
          lines: [{ lineCounter: 1, description: 'A', quantity: 1, printGroupNumber: 4 }],
        },
      ],
    })
    expect(clamped.pageSize).toBe(5000)
    expect(clamped.totalPages).toBe(3)
    expect(clamped.totalValue).toBeNull()
  })
})

describe('paid receipt locationNumber (#443)', () => {
  const receipt = {
    transactionNumber: 501,
    saleCompleted: '2026-12-15 12:00:00',
    receiptNumber: 12,
    locationNumber: 2,
    lines: [{ description: 'Coffee', quantity: 1, salesInc: 6, lineCounter: 1 }],
  }

  it('reads Receipt.LocationNumber camelCase and PascalCase into a number or null', () => {
    expect(parsePaidReceipt(receipt)?.locationNumber).toBe(2)
    expect(
      parsePaidReceipt({
        TransactionNumber: 502,
        SaleCompleted: '2026-12-15 12:00:00',
        LocationNumber: '1',
        Lines: [{ Description: 'Tea', Quantity: 1, SalesInc: 4, LineCounter: 1 }],
      })?.locationNumber,
    ).toBe(1)
    expect(
      parsePaidReceipt({
        transactionNumber: 503,
        saleCompleted: '2026-12-15 12:00:00',
        lines: [{ description: 'Water', quantity: 1, salesInc: 3, lineCounter: 1 }],
      })?.locationNumber,
    ).toBeNull()
  })
})

describe('SwiftDOSnet #109 parent-linkage + instruction passthrough (#667)', () => {
  it('reads parentDetailId, parentLineCounter and parentInventoryCode on paid lines', () => {
    const receipt = parsePaidReceipt({
      transactionNumber: 601,
      saleCompleted: '2026-12-30 12:00:00',
      lines: [
        {
          lineCounter: 1,
          inventoryCode: 'BURGER',
          description: 'Burger',
          quantity: 2,
          salesInc: 30,
          printGroupNumber: 4,
        },
        {
          lineCounter: 2,
          inventoryCode: 'PLU CHEESE',
          description: 'Cheese',
          quantity: 1,
          salesInc: 0,
          // Vendor instruction flag overrides the print-group fallback.
          printGroupNumber: 4,
          instruction: true,
          parentLineCounter: 1,
          parentInventoryCode: 'BURGER',
        },
      ],
    })

    expect(receipt?.lines[0].instruction).toBe(false)
    expect(receipt?.lines[1]).toMatchObject({
      inventoryCode: 'PLU CHEESE',
      instruction: true,
      parentLineCounter: 1,
      parentInventoryCode: 'BURGER',
    })
    // Zero parent counters become absent/null rather than a phantom link.
    const zero = parsePaidReceipt({
      transactionNumber: 602,
      lines: [
        {
          lineCounter: 1,
          inventoryCode: 'BURGER',
          description: 'Burger',
          quantity: 1,
          salesInc: 15,
          printGroupNumber: 4,
          parentLineCounter: 0,
          parentDetailId: 0,
          parentInventoryCode: '',
        },
      ],
    })
    expect(zero?.lines[0].parentLineCounter).toBeUndefined()
    expect(zero?.lines[0].parentDetailId).toBeUndefined()
    expect(zero?.lines[0].parentInventoryCode).toBeUndefined()
  })

  it('reads parentDetailId on open kitchen docket lines', () => {
    const dockets = parseKitchenDockets([
      {
        transactionId: 901,
        tableNumber: 4,
        lines: [
          { detailId: 1, description: 'BURGER', quantity: 1, value: 15, printGroup: 'GRILL' },
          {
            detailId: 2,
            description: 'Cheese',
            quantity: 0,
            value: 0,
            printGroup: 'GRILL',
            instruction: true,
            parentDetailId: 1,
            parentInventoryCode: 'BURGER',
          },
        ],
      },
    ])
    expect(dockets[0].lines[1]).toMatchObject({
      instruction: true,
      parentDetailId: 1,
      parentInventoryCode: 'BURGER',
    })
  })
})

describe('KVS course sections, station filter, instructions, splits and holds (#464)', () => {
  function line(overrides: Partial<DocketLine> = {}): DocketLine {
    return {
      detailId: 1,
      addedAt: '2026-12-16 10:00:00',
      inventoryCode: 'ITEM',
      description: 'Item',
      quantity: 1,
      value: 10,
      seat: null,
      clerk: null,
      printGroup: 'GRILL',
      pluText: '',
      system: false,
      instruction: false,
      ...overrides,
    }
  }

  function ticket(
    transactionId: number,
    lines: DocketLine[],
    overrides: Partial<KitchenDocket> = {},
  ): KitchenDocket {
    return {
      transactionId,
      transactionKey: String(transactionId),
      source: 'OPEN_TABLE',
      tableNumber: transactionId,
      tableName: `Table ${transactionId}`,
      booking: '',
      covers: 2,
      clerk: '7',
      terminal: 'BAR',
      opened: '2026-12-16 10:52:00',
      lines,
      ...overrides,
    }
  }

  it('groups lines into ordered print-group sections, preserving vendor order and attaching instructions', () => {
    const sections = docketCourseSections(
      ticket(1, [
        line({ detailId: 1, description: 'ENTREE', printGroup: 'Entrees' }),
        line({ detailId: 2, description: 'NO SAUCE', instruction: true, printGroup: 'ENTREES' }),
        line({ detailId: 3, description: 'MAIN', printGroup: 'Mains' }),
        line({ detailId: 4, description: 'SIDE', printGroup: 'Entrees' }),
      ]),
    )
    // First-seen print-group order; the Entrees section keeps vendor line order;
    // the header label is the raw first-seen print-group text.
    expect(sections.map((section) => [section.station, section.label, section.dishCount])).toEqual([
      ['ENTREES', 'Entrees', 2],
      ['MAINS', 'Mains', 1],
    ])
    expect(sections[0].lines.map((l) => l.description)).toEqual(['ENTREE', 'NO SAUCE', 'SIDE'])
    expect(sections[1].lines.map((l) => [l.description, l.detailId])).toEqual([['MAIN', 3]])
  })

  it('attaches a blank-print-group instruction to the dish above and keeps a different print group apart', () => {
    const blankInstruction = docketCourseSections(
      ticket(1, [
        line({ detailId: 1, description: 'STEAK', printGroup: 'GRILL' }),
        line({ detailId: 2, description: 'NO SAUCE', instruction: true, printGroup: '  ' }),
        line({ detailId: 3, description: 'BEER', printGroup: 'BAR' }),
      ]),
    )
    expect(
      blankInstruction.map((s) => [s.station, s.label, s.lines.map((l) => l.description)]),
    ).toEqual([
      ['GRILL', 'GRILL', ['STEAK', 'NO SAUCE']],
      ['BAR', 'BAR', ['BEER']],
    ])

    const mismatched = docketCourseSections(
      ticket(1, [
        line({ detailId: 1, description: 'STEAK', printGroup: 'GRILL' }),
        line({ detailId: 2, description: 'COFFEE', printGroup: 'CAFE' }),
        line({ detailId: 3, description: 'GLUTEN', instruction: true, printGroup: 'GRILL' }),
      ]),
    )
    // The instruction's print group (GRILL) differs from the dish above (CAFE):
    // it joins its own existing print-group section, not the dish above.
    expect(mismatched.map((s) => [s.station, s.lines.map((l) => l.description)])).toEqual([
      ['GRILL', ['STEAK', 'GLUTEN']],
      ['CAFE', ['COFFEE']],
    ])
  })

  it('handles blank print groups, leading instructions, system rows, raw labels and empty tickets', () => {
    expect(docketCourseSections(ticket(1, []))).toEqual([])
    const sections = docketCourseSections(
      ticket(1, [
        line({ detailId: 1, description: 'COMMENTS', printGroup: '  ', system: true }),
        line({ detailId: 2, description: '2 PLATES', instruction: true, printGroup: '' }),
        line({ detailId: 3, description: 'BEER', printGroup: 'bar' }),
        line({ detailId: 4, description: 'BAR NOTES', instruction: true, printGroup: 'bar' }),
      ]),
    )
    expect(
      sections.map((s) => [s.station, s.label, s.dishCount, s.lines.map((l) => l.description)]),
    ).toEqual([
      ['', '', 0, ['COMMENTS', '2 PLATES']],
      ['BAR', 'bar', 1, ['BEER', 'BAR NOTES']],
    ])
    // One print group (even mixed case) is a single section so the UI hides headers.
    expect(docketCourseSections(ticket(1, [line({ printGroup: 'grill' }), line({ detailId: 2, printGroup: 'GRILL' })]))).toHaveLength(1)
  })

  it('filters lines by station with UNSTATIONED (line-level filter)', () => {
    const grill = line({ printGroup: 'GRILL' })
    const blank = line({ printGroup: '  ' })
    expect(docketTicketKey('STRAIGHT', '501')).toBe('STRAIGHT:501')
    expect(docketLineMatchesStation(grill, DOCKET_ALL_STATIONS)).toBe(true)
    expect(docketLineMatchesStation(grill, 'grill')).toBe(true)
    expect(docketLineMatchesStation(grill, DOCKET_UNSTATIONED)).toBe(false)
    expect(docketLineMatchesStation(blank, DOCKET_UNSTATIONED)).toBe(true)
    expect(docketLineMatchesStation(blank, 'GRILL')).toBe(false)
    expect(docketStationMatches('', DOCKET_UNSTATIONED)).toBe(true)
    expect(docketStationMatches('BAR', 'bar')).toBe(true)
    // A ticket is included when any dish matches; other-station dishes stay visible.
    const mixed = ticket(1, [grill, line({ detailId: 2, printGroup: 'BAR', description: 'BEER' })])
    expect(docketMatchesStation(mixed, 'GRILL')).toBe(true)
    expect(docketMatchesStation(mixed, DOCKET_UNSTATIONED)).toBe(false)
  })

  it('detects print-group splits heuristically for the same table/booking sharing a print group', () => {
    const a = ticket(9001, [line({ detailId: 1, printGroup: 'GRILL', description: 'STEAK' })], {
      tableNumber: 12,
      booking: 'SMITH',
    })
    const b = ticket(9002, [line({ detailId: 2, printGroup: 'GRILL', description: 'FISH' })], {
      tableNumber: 12,
      booking: 'SMITH',
    })
    const c = ticket(9003, [line({ detailId: 3, printGroup: 'GRILL', description: 'MAIN' })], {
      tableNumber: 13,
      booking: 'JONES',
    })
    const straight = ticket(501, [line({ detailId: 4, printGroup: 'GRILL' })], {
      source: 'STRAIGHT',
      tableNumber: 0,
      booking: '',
    })
    const hints = docketSplitHints([a, b, c, straight])
    expect(hints['OPEN_TABLE:9001']).toEqual({
      groupKey: 'T:12',
      label: 'SMITH',
      ticketCount: 2,
      sharedStations: ['GRILL'],
    })
    expect(hints['OPEN_TABLE:9002']).toEqual(hints['OPEN_TABLE:9001'])
    expect(hints['OPEN_TABLE:9003']).toBeUndefined()
    expect(hints['STRAIGHT:501']).toBeUndefined()

    // Same table/booking without a shared print-group label is not a split hint.
    const pairA = ticket(20, [line({ detailId: 1, printGroup: 'GRILL' })], { tableNumber: 20 })
    const pairB = ticket(21, [line({ detailId: 2, printGroup: 'BAR' })], { tableNumber: 20 })
    expect(docketSplitHints([pairA, pairB])).toEqual({})
  })

  it('annotates instruction lines with derived fields without touching raw text or dishes', () => {
    const lines = annotateDocketInstructionLines([
      line({ detailId: 1, description: 'STEAK', printGroup: 'GRILL' }),
      line({ detailId: 2, description: '2 PLATES', instruction: true }),
      line({ detailId: 3, description: 'WHOLE DOCKET ON HOLD', instruction: true }),
      line({ detailId: 4, description: 'No ice', instruction: true }),
      line({ detailId: 5, description: 'GLUTEN', instruction: true }),
    ])
    expect(lines[0].instructionKind).toBeUndefined()
    expect(lines[0].description).toBe('STEAK')
    expect(lines[1]).toMatchObject({
      description: '2 PLATES',
      instructionKind: 'PLATE_COUNT',
      plateCount: 2,
      instructionAllergens: [],
    })
    expect(lines[2]).toMatchObject({
      description: 'WHOLE DOCKET ON HOLD',
      instructionKind: 'HOLD',
      instructionHoldScope: 'TICKET',
    })
    expect(lines[3]).toMatchObject({
      description: 'No ice',
      instructionKind: 'GENERIC',
      plateCount: null,
      instructionAllergens: [],
    })
    expect(lines[4]).toMatchObject({
      description: 'GLUTEN',
      instructionKind: 'ALLERGEN',
      instructionAllergens: ['GLUTEN'],
    })
  })

  it('collects the instruction allergens attached below each dish', () => {
    const lines = annotateDocketInstructionLines([
      line({ detailId: 1, description: 'STEAK' }),
      line({ detailId: 2, description: 'GLUTEN', instruction: true }),
      line({ detailId: 3, description: 'MILK / EGG', instruction: true }),
      line({ detailId: 4, description: 'SALAD' }),
      line({ detailId: 5, description: 'SESAME', instruction: true }),
      line({ detailId: 6, description: 'COMMENTS', system: true }),
      line({ detailId: 7, description: 'PEANUT', instruction: true }),
    ])
    expect(docketDishInstructionAllergens(lines)).toEqual({
      0: ['GLUTEN', 'EGG', 'MILK'],
      3: ['SESAME'],
    })
  })

  it('derives line/ticket holds and excludes held lines from waiting-age alerts and straight completion', () => {
    const oldIso = '2026-12-16T10:00:00.000Z'
    const lateLine = line({ status: 'COOKING', statusAt: oldIso, printGroup: 'GRILL' })
    const now = new Date('2026-12-16T10:30:00.000Z')
    expect(isDocketLineWaitingTooLong(lateLine, now)).toBe(true)
    expect(isDocketLineWaitingTooLong({ ...lateLine, held: true }, now)).toBe(false)
    expect(isDocketLineWaitingTooLong(lateLine, now, true)).toBe(false)
    // Instructions never alert, held or not.
    expect(isDocketLineWaitingTooLong({ ...lateLine, instruction: true }, now)).toBe(false)

    expect(isDocketLineHeld({ held: true })).toBe(true)
    expect(isDocketLineHeld({ held: false })).toBe(false)
    expect(isDocketTicketHeld({ lines: [line(), line({ held: true })] })).toBe(true)
    expect(isDocketTicketHeld({ lines: [line()], held: true })).toBe(true)
    expect(isDocketTicketHeld({ lines: [line()], held: false })).toBe(false)

    const served = ticket(501, [line({ status: 'SERVED' })], {
      source: 'STRAIGHT',
      tableNumber: 0,
    })
    expect(shouldHideStraightDocket(served)).toBe(true)
    expect(shouldHideStraightDocket({ ...served, held: true })).toBe(false)
    expect(
      shouldHideStraightDocket({
        ...served,
        lines: [line({ status: 'SERVED', held: true })],
      }),
    ).toBe(false)
  })
})

describe('raw SwiftPOS printGroupNumber on docket lines (#630)', () => {
  it('keeps printGroupNumber on open-table dish + instruction lines and preserves a resolved id', () => {
    const dockets = parseKitchenDockets([
      {
        transactionId: 9001,
        tableNumber: 12,
        locationNumber: 1,
        locationName: 'Akarana Eatery',
        lines: [
          {
            detailId: 1,
            description: 'STEAK',
            quantity: 1,
            printGroup: 'Beer',
            printGroupNumber: 18,
            instruction: false,
            printGroupId: 'g-beer',
          },
          {
            detailId: 2,
            description: 'NO SAUCE',
            quantity: 0,
            printGroup: 'Global Instructions',
            printGroupNumber: 20,
            instruction: true,
            printGroupId: 'g-beer',
          },
          { detailId: 3, description: 'OLD LINE', quantity: 1, printGroup: 'Bar' },
        ],
      },
    ])
    expect(dockets[0].lines[0]).toMatchObject({
      printGroup: 'Beer',
      printGroupNumber: 18,
      printGroupId: 'g-beer',
    })
    expect(dockets[0].lines[1]).toMatchObject({
      printGroupNumber: 20,
      instruction: true,
      printGroupId: 'g-beer',
    })
    // Legacy row without a number stays null (and no printGroupId key is invented).
    expect(dockets[0].lines[2].printGroupNumber).toBeNull()
    expect(dockets[0].lines[2].printGroupId).toBeUndefined()
  })

  it('keeps printGroupNumber on paid/straight dish and modifier lines (0/20 included)', () => {
    const receipt = parsePaidReceipt({
      transactionNumber: 501,
      locationNumber: 2,
      locationName: 'Upstairs',
      lines: [
        {
          lineCounter: 1,
          inventoryCode: 'PIZZA-MARG',
          description: 'Margherita',
          quantity: 1,
          salesInc: 22,
          printGroupNumber: 4,
          printGroupDescription: 'Pizzas',
        },
        {
          lineCounter: 2,
          inventoryCode: 'EXTRA',
          description: 'Extra cheese',
          quantity: 1,
          salesInc: 0,
          printGroupNumber: 0,
          printGroupDescription: 'Unassigned',
        },
        {
          lineCounter: 3,
          inventoryCode: 'NOTE',
          description: 'No onion',
          quantity: 1,
          salesInc: 0,
          printGroupNumber: 20,
          printGroupDescription: 'Global Instructions',
        },
      ],
    })
    expect(receipt?.locationName).toBe('Upstairs')
    expect(receipt?.lines[0]).toMatchObject({
      description: 'Margherita',
      printGroupNumber: 4,
      instruction: false,
    })
    expect(receipt?.lines[1]).toMatchObject({
      description: 'Extra cheese',
      printGroupNumber: 0,
      instruction: true,
    })
    expect(receipt?.lines[2]).toMatchObject({
      description: 'No onion',
      printGroupNumber: 20,
      instruction: true,
    })
  })
})

describe('DOCKETS board location helpers (#630)', () => {
  it('labels locations from locationName with a LOCATION <n> fallback', () => {
    expect(docketLocationLabel({ locationNumber: 1, locationName: 'Akarana Eatery' })).toBe(
      'Akarana Eatery',
    )
    expect(docketLocationLabel({ locationNumber: 2, locationName: null })).toBe('LOCATION 2')
    expect(docketLocationLabel({ locationNumber: null, locationName: null })).toBe('')
  })

  it('builds distinct sorted location options using the first known name', () => {
    expect(
      docketLocationOptions([
        { locationNumber: 2, locationName: null },
        { locationNumber: 1, locationName: null },
        { locationNumber: 1, locationName: 'Akarana Eatery' },
        { locationNumber: null, locationName: null },
      ]),
    ).toEqual([
      { value: '1', number: 1, label: 'Akarana Eatery' },
      { value: '2', number: 2, label: 'LOCATION 2' },
    ])
  })

  it('keeps untagged tickets when a location filter is selected', () => {
    const tickets = [
      { transactionId: 1, locationNumber: 1 },
      { transactionId: 2, locationNumber: 2 },
      { transactionId: 3, locationNumber: null },
    ]
    expect(filterDocketsByBoardLocation(tickets, null).map((t) => t.transactionId)).toEqual([
      1, 2, 3,
    ])
    expect(filterDocketsByBoardLocation(tickets, 1).map((t) => t.transactionId)).toEqual([1, 3])
  })
})
