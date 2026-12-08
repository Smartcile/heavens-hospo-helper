import { describe, it, expect } from 'vitest'
import {
  describeSeriesConflict,
  expectedSeriesDayCount,
  findSeriesOverlaps,
  mergeSeriesRange,
  seriesRangeFromRows,
  standaloneDatesInRange,
  weeklyDatesBetween,
} from '@/lib/availability-series'
import { SERIES_HORIZON_WEEKS } from '@/lib/availability'

const row = (
  date: string,
  seriesId: string | null,
  over: Partial<{ seriesStartDate: string | null; seriesEndDate: string | null; deletedAt: Date | null }> = {},
) => ({
  date,
  seriesId,
  seriesStartDate: null,
  seriesEndDate: null,
  deletedAt: null,
  ...over,
})

describe('weeklyDatesBetween', () => {
  it('walks every 7th day up to and including the end', () => {
    expect(weeklyDatesBetween('2026-01-01', '2026-01-29')).toEqual([
      '2026-01-01',
      '2026-01-08',
      '2026-01-15',
      '2026-01-22',
      '2026-01-29',
    ])
  })

  it('includes a partial final week only when the end lands on the cadence', () => {
    expect(weeklyDatesBetween('2026-01-01', '2026-01-28')).toEqual([
      '2026-01-01',
      '2026-01-08',
      '2026-01-15',
      '2026-01-22',
    ])
  })

  it('materialises a no-end series to the existing 104-week horizon', () => {
    const dates = weeklyDatesBetween('2026-01-01', null)
    expect(dates).toHaveLength(SERIES_HORIZON_WEEKS)
    expect(dates[0]).toBe('2026-01-01')
    expect(dates[dates.length - 1]).toBe('2027-12-23')
  })

  it('returns a single date for a one-week range and nothing when the end precedes the start', () => {
    expect(weeklyDatesBetween('2026-01-01', '2026-01-01')).toEqual(['2026-01-01'])
    expect(weeklyDatesBetween('2026-01-08', '2026-01-01')).toEqual([])
  })
})

describe('seriesRangeFromRows', () => {
  it('derives the start / end / weekday from the owned rows', () => {
    const range = seriesRangeFromRows('s1', [
      row('2026-01-08', 's1'),
      row('2026-01-01', 's1', { seriesEndDate: '2026-02-26' }),
      row('2026-01-15', 's1'),
    ])
    expect(range).toMatchObject({
      seriesId: 's1',
      startDate: '2026-01-01',
      endDate: '2026-02-26',
      weekday: 4,
      dates: ['2026-01-01', '2026-01-08', '2026-01-15'],
    })
  })

  it('prefers a stored series start over the earliest remaining row', () => {
    const range = seriesRangeFromRows('s1', [
      row('2026-01-15', 's1', { seriesStartDate: '2026-01-01' }),
      row('2026-01-22', 's1', { seriesStartDate: '2026-01-01' }),
    ])
    expect(range?.startDate).toBe('2026-01-01')
  })

  it('ignores other series and soft-deleted rows, and returns null with no rows', () => {
    expect(seriesRangeFromRows('s1', [row('2026-01-01', 's2')])).toBeNull()
    expect(seriesRangeFromRows('s1', [])).toBeNull()
    const range = seriesRangeFromRows('s1', [
      row('2026-01-01', 's1', { deletedAt: new Date() }),
      row('2026-01-08', 's1'),
    ])
    expect(range?.dates).toEqual(['2026-01-08'])
  })
})

describe('findSeriesOverlaps', () => {
  const rows = [
    row('2026-01-01', 'a', { seriesEndDate: '2026-02-26' }),
    row('2026-01-08', 'a', { seriesEndDate: '2026-02-26' }),
    row('2026-01-15', 'a', { seriesEndDate: '2026-02-26' }),
    row('2026-01-08', 'b', { seriesEndDate: '2026-01-29' }),
    row('2026-01-15', 'b', { seriesEndDate: '2026-01-29' }),
    row('2026-01-22', 'b', { seriesEndDate: '2026-01-29' }),
  ]

  it('names the other series sharing any target date', () => {
    const conflicts = findSeriesOverlaps({
      targetDates: ['2026-01-08', '2026-01-15', '2026-01-22'],
      currentSeriesId: 'a',
      rows,
    })
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({
      seriesId: 'b',
      dates: ['2026-01-08', '2026-01-15', '2026-01-22'],
      startDate: '2026-01-08',
      endDate: '2026-01-29',
      count: 3,
    })
  })

  it('does not flag the series being edited or a non-overlapping same-weekday series', () => {
    const other = [
      row('2026-01-01', 'a'),
      row('2026-03-05', 'c'),
    ]
    expect(findSeriesOverlaps({ targetDates: ['2026-01-01'], currentSeriesId: 'a', rows: other })).toEqual([])
  })

  it('excludes soft-deleted rows and returns nothing for empty targets', () => {
    const withDeleted = [
      row('2026-01-01', 'b', { deletedAt: new Date() }),
      row('2026-01-08', 'b'),
    ]
    const conflicts = findSeriesOverlaps({ targetDates: ['2026-01-01'], currentSeriesId: 'a', rows: withDeleted })
    expect(conflicts).toEqual([])
    expect(findSeriesOverlaps({ targetDates: [], currentSeriesId: 'a', rows: withDeleted })).toEqual([])
  })
})

describe('standaloneDatesInRange', () => {
  it('lists detached / one-off days inside the target dates', () => {
    const rows = [
      row('2026-01-01', null),
      row('2026-01-08', 's1'),
      row('2026-01-15', null, { deletedAt: new Date() }),
    ]
    expect(standaloneDatesInRange(['2026-01-01', '2026-01-08', '2026-01-15'], rows)).toEqual(['2026-01-01'])
  })
})

describe('mergeSeriesRange', () => {
  it('unions two finite ranges', () => {
    expect(mergeSeriesRange(
      { startDate: '2026-01-08', endDate: '2026-02-26' },
      { startDate: '2026-01-01', endDate: '2026-01-29' },
    )).toEqual({ startDate: '2026-01-01', endDate: '2026-02-26' })
  })

  it('lets a no-end range win', () => {
    expect(mergeSeriesRange(
      { startDate: '2026-01-08', endDate: null },
      { startDate: '2026-01-01', endDate: '2026-01-29' },
    )).toEqual({ startDate: '2026-01-01', endDate: null })
  })
})

describe('describeSeriesConflict', () => {
  it('names the weekday, the count and the range day-first', () => {
    const text = describeSeriesConflict({
      seriesId: 'b',
      dates: ['2026-01-08', '2026-01-15'],
      startDate: '2026-01-01',
      endDate: '2026-03-19',
      count: 2,
    })
    expect(text).toBe('2 THURSDAYS, 01-01-2026 → 19-03-2026')
  })

  it('handles a no-end series and a single-day range', () => {
    expect(describeSeriesConflict({
      seriesId: 'b',
      dates: ['2026-01-01'],
      startDate: '2026-01-01',
      endDate: null,
      count: 1,
    })).toBe('1 THURSDAY, FROM 01-01-2026, NO END DATE')
    expect(describeSeriesConflict({
      seriesId: 'b',
      dates: ['2026-01-01'],
      startDate: '2026-01-01',
      endDate: '2026-01-01',
      count: 1,
    })).toBe('1 THURSDAY, 01-01-2026')
  })
})

describe('expectedSeriesDayCount', () => {
  it('counts FROM from the anchor and ALL from the declared start', () => {
    const seriesStartDate = '2026-01-01'
    const seriesEndDate = '2026-01-29'
    expect(expectedSeriesDayCount({ scope: 'FROM', anchor: '2026-01-15', seriesStartDate, seriesEndDate })).toBe(3)
    expect(expectedSeriesDayCount({ scope: 'ALL', anchor: '2026-01-15', seriesStartDate, seriesEndDate })).toBe(5)
  })

  it('uses the horizon for no-end series and 0 when the end precedes the start', () => {
    expect(expectedSeriesDayCount({
      scope: 'FROM',
      anchor: '2026-01-15',
      seriesStartDate: '2026-01-01',
      seriesEndDate: null,
    })).toBe(SERIES_HORIZON_WEEKS)
    expect(expectedSeriesDayCount({
      scope: 'FROM',
      anchor: '2026-02-01',
      seriesStartDate: '2026-01-01',
      seriesEndDate: '2026-01-29',
    })).toBe(0)
  })
})
