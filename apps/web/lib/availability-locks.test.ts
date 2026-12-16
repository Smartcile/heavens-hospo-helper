import { describe, expect, it } from 'vitest'
import {
  LOCKED_ROWS_CAP,
  LOCK_EVENTS_CAP,
  capLockEvents,
  capLockedRows,
  describeLockHistory,
  describeLockedSince,
  filterLockedRows,
  groupLockedByPerson,
  groupLockedRows,
  lockCounts,
  summariseLockEvents,
  normaliseLockSeriesMode,
  normaliseLockedStatus,
  type AvailabilityLockEventRow,
  type LockedAvailabilityRow,
} from '@/lib/availability-locks'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'

function row(over: Partial<LockedAvailabilityRow> = {}): LockedAvailabilityRow {
  return {
    id: 'r1',
    staffId: 'st1',
    staffName: 'TAYLOR REED',
    date: '2026-12-10',
    status: 'APPROVED',
    type: 'AVAILABLE',
    isAllDay: true,
    windows: [],
    lockedAt: '2026-12-01T01:00:00.000Z',
    lockedById: 'm1',
    lockedByName: 'SAM LEE',
    lockedReason: null,
    seriesId: null,
    seriesStartDate: null,
    seriesEndDate: null,
    ...over,
  }
}

function event(over: Partial<AvailabilityLockEventRow> = {}): AvailabilityLockEventRow {
  return {
    id: 'e1',
    staffId: 'st1',
    staffName: 'TAYLOR REED',
    date: '2026-12-10',
    action: 'LOCK',
    actorId: 'm1',
    actorName: 'SAM LEE',
    reason: null,
    createdAt: '2026-12-01T01:00:00.000Z',
    ...over,
  }
}

describe('normalise lock filters', () => {
  it('accepts known statuses and falls back to ALL', () => {
    expect(normaliseLockedStatus('pending')).toBe('PENDING')
    expect(normaliseLockedStatus('DECLINED')).toBe('DECLINED')
    expect(normaliseLockedStatus('nope')).toBe('ALL')
    expect(normaliseLockedStatus(null)).toBe('ALL')
  })

  it('accepts known series modes and falls back to ALL', () => {
    expect(normaliseLockSeriesMode('series')).toBe('SERIES')
    expect(normaliseLockSeriesMode('standalone')).toBe('STANDALONE')
    expect(normaliseLockSeriesMode('nope')).toBe('ALL')
  })
})

describe('filterLockedRows', () => {
  const rows = [
    row({ id: 'a', date: '2026-12-10' }),
    row({ id: 'b', date: '2026-12-17', status: 'PENDING' }),
    row({ id: 'c', date: '2026-12-24', seriesId: 's1', staffId: 'st2', staffName: 'ANN LEE' }),
    row({ id: 'd', date: '2026-12-31', lockedAt: null }),
  ]

  it('drops rows that are not locked', () => {
    expect(filterLockedRows(rows).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('filters by status, person, date window and series mode', () => {
    expect(filterLockedRows(rows, { status: 'PENDING' }).map((r) => r.id)).toEqual(['b'])
    expect(filterLockedRows(rows, { staffId: 'st2' }).map((r) => r.id)).toEqual(['c'])
    expect(filterLockedRows(rows, { from: '2026-12-15', to: '2026-12-24' }).map((r) => r.id)).toEqual(['b', 'c'])
    expect(filterLockedRows(rows, { series: 'SERIES' }).map((r) => r.id)).toEqual(['c'])
    expect(filterLockedRows(rows, { series: 'STANDALONE' }).map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('sorts by date then person', () => {
    const sorted = filterLockedRows([
      row({ id: 'b', date: '2026-12-17', staffName: 'ANN LEE', staffId: 'st2' }),
      row({ id: 'a', date: '2026-12-10', staffName: 'TAYLOR REED' }),
    ])
    expect(sorted.map((r) => r.id)).toEqual(['a', 'b'])
  })
})

describe('groupLockedByPerson / groupLockedRows', () => {
  it('groups by person, then series versus standalone', () => {
    const groups = groupLockedByPerson([
      row({ id: 'a', date: '2026-12-10' }),
      row({ id: 'b', date: '2026-12-17' }),
      row({ id: 'c', date: '2026-12-24', seriesId: 's1', seriesStartDate: '2026-12-24', seriesEndDate: '2027-01-07' }),
      row({ id: 'd', date: '2026-12-31', seriesId: 's1', seriesStartDate: '2026-12-24', seriesEndDate: '2027-01-07' }),
    ])

    expect(groups).toHaveLength(1)
    expect(groups[0].rows.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(groups[0].standalone.map((r) => r.id)).toEqual(['a', 'b'])
    expect(groups[0].series).toHaveLength(1)
    expect(groups[0].series[0]).toMatchObject({
      seriesId: 's1',
      startDate: '2026-12-24',
      endDate: '2027-01-07',
      dates: ['2026-12-24', '2026-12-31'],
      count: 2,
    })
  })

  it('splits multiple people and returns flattened groups', () => {
    const rows = [
      row({ id: 'a', staffId: 'st1', staffName: 'TAYLOR REED' }),
      row({ id: 'b', staffId: 'st2', staffName: 'ANN LEE', seriesId: 's2', seriesStartDate: '2026-12-17' }),
    ]
    const people = groupLockedByPerson(rows)
    expect(people.map((p) => p.staffId)).toEqual(['st2', 'st1']) // ANN before TAYLOR
    const flat = groupLockedRows(rows)
    expect(flat.series.map((s) => s.seriesId)).toEqual(['s2'])
    expect(flat.standalone.map((r) => r.id)).toEqual(['a'])
  })
})

describe('summariseLockEvents / describeLockHistory', () => {
  it('counts every lock and tracks the last unlock actor', () => {
    const summary = summariseLockEvents([
      event({ id: 'e1', createdAt: '2026-12-01T01:00:00.000Z' }),
      event({ id: 'e3', createdAt: '2026-12-03T01:00:00.000Z' }),
      event({ id: 'e2', action: 'UNLOCK', createdAt: '2026-12-02T01:00:00.000Z', actorName: 'SAM LEE' }),
    ]).get('st1:2026-12-10')

    expect(summary).toMatchObject({ lockCount: 2, unlockCount: 1, lastUnlockedByName: 'SAM LEE' })
    expect(describeLockHistory(summary)).toBe('LOCKED 2× · LAST UNLOCKED 02-12-2026 BY SAM LEE')
  })

  it('has no line when a day has no events (pre-history lock)', () => {
    expect(describeLockHistory(undefined)).toBe('')
    expect(describeLockHistory(summariseLockEvents([]).get('x:y'))).toBe('')
  })

  it('describes a pre-deploy lock by its lock date', () => {
    expect(describeLockedSince('2026-12-01T01:00:00.000Z')).toBe('LOCKED SINCE 01-12-2026')
    expect(describeLockedSince(null)).toBe('')
  })

  it('uses the local day for a UTC+13 morning lock — never the previous UTC day', () => {
    // 09:00 on 01-12-2026 in UTC+13 is 30-11-2026T20:00Z. A raw ISO slice would
    // show 30-11-2026; the modal's `when()` (and this helper) use the local day.
    const iso = '2026-12-01T09:00:00+13:00'
    const local = formatDateDMY(localDayKey(new Date(iso)))
    const utcSlice = formatDateDMY(iso.slice(0, 10))

    expect(describeLockedSince(iso)).toBe(`LOCKED SINCE ${local}`)
    const summary = summariseLockEvents([
      event({ action: 'UNLOCK', createdAt: iso, actorName: 'SAM LEE' }),
    ]).get('st1:2026-12-10')
    expect(describeLockHistory(summary)).toContain(`LAST UNLOCKED ${local}`)
    if (local !== utcSlice) {
      expect(describeLockedSince(iso)).not.toContain(utcSlice)
    }
  })
})

describe('lockCounts', () => {
  it('counts statuses, people, series and standalone days', () => {
    const counts = lockCounts([
      row({ id: 'a' }),
      row({ id: 'b', status: 'PENDING' }),
      row({ id: 'c', status: 'DECLINED', staffId: 'st2' }),
      row({ id: 'd', seriesId: 's1' }),
    ])
    expect(counts).toEqual({
      total: 4,
      pending: 1,
      approved: 2,
      declined: 1,
      people: 2,
      series: 1,
      standalone: 3,
    })
  })
})

describe('caps', () => {
  it('caps rows and reports truncation', () => {
    const rows = Array.from({ length: LOCKED_ROWS_CAP + 1 }, (_, i) => row({ id: `r${i}` }))
    const capped = capLockedRows(rows)
    expect(capped.rows).toHaveLength(LOCKED_ROWS_CAP)
    expect(capped.truncated).toBe(true)
    expect(capLockedRows(rows.slice(0, 2)).truncated).toBe(false)
  })

  it('caps events and reports truncation', () => {
    const events = Array.from({ length: LOCK_EVENTS_CAP + 1 }, (_, i) => event({ id: `e${i}` }))
    const capped = capLockEvents(events)
    expect(capped.events).toHaveLength(LOCK_EVENTS_CAP)
    expect(capped.truncated).toBe(true)
    expect(capLockEvents(events.slice(0, 2)).truncated).toBe(false)
  })
})
