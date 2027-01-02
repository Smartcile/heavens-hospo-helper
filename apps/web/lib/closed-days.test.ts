import { describe, expect, it } from 'vitest'
import {
  CLOSED_DAY_AREAS,
  DEFAULT_CLOSED_AREAS,
  areaRowData,
  areasFromFlags,
  buildClosedDayImpactCopy,
  closedDateKeysForArea,
  closedRecordForDate,
  dateFromKey,
  describeClosedDay,
  describeDeselectedAreas,
  deselectedAreas,
  filterClosedDaysForArea,
  hasAnyGrant,
  isClosedForArea,
  isTaskExpectedOnDate,
  isValidDateKey,
  mergeClosureRecords,
  normaliseClosedLabel,
  parseClosurePayload,
  type ClosedDayImpact,
  type ClosedDayRecord,
} from '@/lib/closed-days'
import { isTaskDueOnDate, type SchedulableTask } from '@/lib/scheduling'

const DAILY: SchedulableTask = {
  scheduleType: 'DAILY',
  scheduleDays: [],
  customCron: null,
}

function record(over: Partial<ClosedDayRecord> = {}): ClosedDayRecord {
  return {
    id: 'c1',
    venueId: 'v1',
    date: '2026-12-25',
    label: 'CHRISTMAS',
    areas: { ...DEFAULT_CLOSED_AREAS },
    ...over,
  }
}

describe('closed-day helpers', () => {
  it('defaults every area to affected', () => {
    expect(CLOSED_DAY_AREAS).toEqual(['tasks', 'calendar', 'roster', 'budget'])
    expect(DEFAULT_CLOSED_AREAS).toEqual({ tasks: true, calendar: true, roster: true, budget: true })
    expect(areasFromFlags(null)).toEqual(DEFAULT_CLOSED_AREAS)
  })

  it('normalises labels (trim, uppercase, blank null, 80-char cap)', () => {
    expect(normaliseClosedLabel('  christmas day  ')).toBe('CHRISTMAS DAY')
    expect(normaliseClosedLabel('   ')).toBeNull()
    expect(normaliseClosedLabel(null)).toBeNull()
    expect(normaliseClosedLabel('x'.repeat(120))).toHaveLength(80)
  })

  it('validates date keys and parses closure payloads', () => {
    expect(isValidDateKey('2026-12-25')).toBe(true)
    expect(isValidDateKey('2026-02-30')).toBe(false)
    expect(isValidDateKey('25-12-2026')).toBe(false)
    expect(isValidDateKey(20261225)).toBe(false)

    expect(parseClosurePayload({ date: '2026-12-25' })).toEqual({
      ok: true,
      value: { date: '2026-12-25', label: null, areas: DEFAULT_CLOSED_AREAS },
    })
    expect(parseClosurePayload({
      date: '2026-12-25',
      label: ' closed for stocktake ',
      areas: { roster: false },
    })).toEqual({
      ok: true,
      value: {
        date: '2026-12-25',
        label: 'CLOSED FOR STOCKTAKE',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      },
    })

    expect(parseClosurePayload(null).ok).toBe(false)
    expect(parseClosurePayload({ date: 'bad' }).ok).toBe(false)
    expect(parseClosurePayload({ date: '2026-12-25', label: 42 }).ok).toBe(false)
    expect(parseClosurePayload({ date: '2026-12-25', areas: 'all' }).ok).toBe(false)
    expect(parseClosurePayload({ date: '2026-12-25', areas: { tasks: 'yes' } }).ok).toBe(false)
  })

  it('maps DB affects* flags to area booleans and back', () => {
    const flags = {
      affectsTasks: true,
      affectsCalendar: false,
      affectsRoster: true,
      affectsBudget: false,
    }
    const areas = areasFromFlags(flags)
    expect(areas).toEqual({ tasks: true, calendar: false, roster: true, budget: false })
    expect(areaRowData(areas)).toEqual(flags)
  })

  it('answers closure predicates per area and date', () => {
    const records = [
      record({ id: 'c1', date: '2026-12-25', areas: { tasks: true, calendar: false, roster: true, budget: true } }),
      record({ id: 'c2', venueId: 'v2', date: '2026-12-26', areas: { ...DEFAULT_CLOSED_AREAS } }),
    ]
    expect(isClosedForArea(records, '2026-12-25', 'tasks')).toBe(true)
    expect(isClosedForArea(records, '2026-12-25', 'calendar')).toBe(false)
    expect(isClosedForArea(records, '2026-12-25', 'roster')).toBe(true)
    expect(isClosedForArea(records, '2026-12-26', 'tasks')).toBe(true) // same date-key match
    expect(isClosedForArea(records, '2026-12-27', 'tasks')).toBe(false)
    expect(isClosedForArea(null, '2026-12-25', 'tasks')).toBe(false)

    // Venue filtering happens before these helpers; the v1 set never sees v2's day.
    const v1Only = records.filter((r) => r.venueId === 'v1')
    expect(isClosedForArea(v1Only, '2026-12-26', 'tasks')).toBe(false)
    expect(closedRecordForDate(v1Only, '2026-12-25')?.id).toBe('c1')
    expect(closedRecordForDate(v1Only, '2026-12-26')).toBeNull()
    expect(filterClosedDaysForArea(records, 'calendar').map((r) => r.id)).toEqual(['c2'])
    expect([...closedDateKeysForArea(records, 'roster')]).toEqual(['2026-12-25', '2026-12-26'])
  })

  it('describes closures and deselected areas', () => {
    expect(describeDeselectedAreas(DEFAULT_CLOSED_AREAS)).toBe('')
    expect(deselectedAreas({ ...DEFAULT_CLOSED_AREAS, roster: false })).toEqual(['roster'])
    expect(describeDeselectedAreas({ ...DEFAULT_CLOSED_AREAS, roster: false, budget: false }))
      .toBe('NOT AFFECTING: ROSTER, BUDGET')
    expect(describeClosedDay(null)).toBe('')
    expect(describeClosedDay({ label: null, areas: DEFAULT_CLOSED_AREAS })).toBe('CLOSED')
    expect(describeClosedDay({ label: 'CHRISTMAS', areas: DEFAULT_CLOSED_AREAS }))
      .toBe('CLOSED — CHRISTMAS')
    expect(describeClosedDay({ label: 'STOCKTAKE', areas: { ...DEFAULT_CLOSED_AREAS, roster: false } }))
      .toBe('CLOSED — STOCKTAKE · NOT AFFECTING: ROSTER')
  })

  it('merges closure lists by date (incoming wins) sorted by date', () => {
    const base = [record({ id: 'a', date: '2026-12-25' }), record({ id: 'b', date: '2026-12-20' })]
    const incoming = [record({ id: 'a2', date: '2026-12-25', label: 'UPDATED' }), record({ id: 'c', date: '2026-12-27' })]
    const merged = mergeClosureRecords(base, incoming)
    expect(merged.map((r) => `${r.date}:${r.id}`)).toEqual([
      '2026-12-20:b',
      '2026-12-25:a2',
      '2026-12-27:c',
    ])
    expect(merged[1].label).toBe('UPDATED')
  })

  it('checks any-of permission grants and builds UTC dates from keys', () => {
    expect(hasAnyGrant(['team.roster.view'], ['calendar.calendar.view', 'team.roster.view'])).toBe(true)
    expect(hasAnyGrant([], ['calendar.calendar.view'])).toBe(false)
    expect(dateFromKey('2026-12-25').toISOString()).toBe('2026-12-25T00:00:00.000Z')
  })
})

describe('isTaskExpectedOnDate', () => {
  const date = new Date('2026-12-25T00:00:00.000Z')

  it('matches isTaskDueOnDate when the date is not closed', () => {
    expect(isTaskExpectedOnDate(DAILY, date)).toBe(true)
    expect(isTaskExpectedOnDate(DAILY, date, new Set())).toBe(true)
    const weekly: SchedulableTask = { ...DAILY, scheduleType: 'WEEKLY', scheduleDays: [1] }
    expect(isTaskDueOnDate(weekly, date)).toBe(false)
    expect(isTaskExpectedOnDate(weekly, date, new Set(['2026-12-25']))).toBe(false)
  })

  it('returns false on a task-closed date (accepts a Set or array key list)', () => {
    expect(isTaskDueOnDate(DAILY, date)).toBe(true)
    expect(isTaskExpectedOnDate(DAILY, date, new Set(['2026-12-25']))).toBe(false)
    expect(isTaskExpectedOnDate(DAILY, date, ['2026-12-25'])).toBe(false)
    expect(isTaskExpectedOnDate(DAILY, date, new Set(['2026-12-24']))).toBe(true)
  })
})

describe('buildClosedDayImpactCopy', () => {
  const base: ClosedDayImpact = {
    date: '2026-12-25',
    tasksDue: 3,
    shifts: 2,
    publishedShifts: 1,
    openShifts: 1,
    budgetDay: { exists: true, revenue: 2500, pinnedAmount: 400, year: 2026, month: 12 },
  }

  it('reports task, shift, open-shift and budget impact counts', () => {
    const lines = buildClosedDayImpactCopy(base)
    expect(lines).toEqual([
      '3 TASKS DUE ON THIS DAY WILL NOT BE REQUIRED.',
      '2 SHIFTS ROSTERED (1 PUBLISHED) — SHIFTS ARE KEPT, NEVER DELETED.',
      '1 OPEN SHIFT ON THIS DAY.',
      'BUDGET DAY IS SET UP WITH $2,500 REVENUE AND A $400 PIN.',
    ])
  })

  it('handles an empty day with no budget row', () => {
    const lines = buildClosedDayImpactCopy({
      ...base,
      tasksDue: 0,
      shifts: 0,
      publishedShifts: 0,
      openShifts: 0,
      budgetDay: { exists: false, revenue: 0, pinnedAmount: null, year: null, month: null },
    })
    expect(lines).toEqual([
      'NO TASKS ARE DUE ON THIS DAY.',
      'NO SHIFTS ARE ROSTERED ON THIS DAY.',
      'NO BUDGET DAY EXISTS FOR THIS DATE YET.',
    ])
  })
})
