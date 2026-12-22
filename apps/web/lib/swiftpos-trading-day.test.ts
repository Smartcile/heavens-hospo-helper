import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SWIFTPOS_SALES_PULL_TIME,
  DEFAULT_SWIFTPOS_TRADING_DAY_START,
  addTradingDays,
  dateToTradingDayKey,
  isSalesPullDue,
  isSalesPullOverdue,
  isTradingDayKey,
  isValidSwiftPosTime,
  lastCompletedTradingDayKey,
  monthStartKeyForTradingDay,
  nextMissingTradingDay,
  normaliseSwiftPosSalesPullTime,
  normaliseSwiftPosTradingDayStart,
  resolveSwiftPosSalesPullTime,
  resolveSwiftPosTradingDayStart,
  salesBackfillClosedDayError,
  salesBackfillRangeError,
  salesPullHealthWindow,
  swiftPosTimeToMinutes,
  swiftPosClosedTradingDayCaption,
  swiftPosServiceTradingDayCaption,
  swiftPosTradingDayCaption,
  tradingDayKey,
  tradingDayKeyToDate,
  tradingDayRangeKeys,
  venueLocalClock,
} from './swiftpos-trading-day'

const TZ = 'Pacific/Auckland'

describe('SwiftPOS trading-day time validation', () => {
  it('accepts strict HH:mm values and rejects malformed ones', () => {
    expect(isValidSwiftPosTime('00:00')).toBe(true)
    expect(isValidSwiftPosTime('06:00')).toBe(true)
    expect(isValidSwiftPosTime('23:59')).toBe(true)
    expect(isValidSwiftPosTime('6:00')).toBe(false)
    expect(isValidSwiftPosTime('24:00')).toBe(false)
    expect(isValidSwiftPosTime('06:60')).toBe(false)
    expect(isValidSwiftPosTime('abc')).toBe(false)
    expect(isValidSwiftPosTime(600)).toBe(false)
  })

  it('defaults blank values and rejects malformed write values', () => {
    expect(DEFAULT_SWIFTPOS_TRADING_DAY_START).toBe('06:00')
    expect(DEFAULT_SWIFTPOS_SALES_PULL_TIME).toBe('06:05')
    expect(normaliseSwiftPosTradingDayStart(null)).toBe('06:00')
    expect(normaliseSwiftPosTradingDayStart(undefined)).toBe('06:00')
    expect(normaliseSwiftPosTradingDayStart('   ')).toBe('06:00')
    expect(normaliseSwiftPosTradingDayStart(' 04:30 ')).toBe('04:30')
    expect(normaliseSwiftPosTradingDayStart('4:30')).toBeNull()
    expect(normaliseSwiftPosTradingDayStart(430)).toBeNull()
    expect(normaliseSwiftPosSalesPullTime('')).toBe('06:05')
    expect(normaliseSwiftPosSalesPullTime('07:15')).toBe('07:15')
    expect(normaliseSwiftPosSalesPullTime('25:00')).toBeNull()
  })

  it('read resolvers fall back to the defaults for legacy/corrupt values', () => {
    expect(resolveSwiftPosTradingDayStart(null)).toBe('06:00')
    expect(resolveSwiftPosTradingDayStart('nope')).toBe('06:00')
    expect(resolveSwiftPosTradingDayStart('05:30')).toBe('05:30')
    expect(resolveSwiftPosSalesPullTime(undefined)).toBe('06:05')
    expect(resolveSwiftPosSalesPullTime('bad')).toBe('06:05')
    expect(resolveSwiftPosSalesPullTime('06:45')).toBe('06:45')
  })

  it('converts HH:mm to minutes since midnight', () => {
    expect(swiftPosTimeToMinutes('00:00')).toBe(0)
    expect(swiftPosTimeToMinutes('06:05')).toBe(365)
    expect(swiftPosTimeToMinutes('23:59')).toBe(1439)
    expect(swiftPosTimeToMinutes('6:00')).toBeNull()
  })
})

describe('tradingDayKey', () => {
  it('treats 05:59 as the previous trading day and 06:00 as the new one (Pacific/Auckland)', () => {
    // Dec is NZDT (UTC+13): 16:59Z = 05:59 on the 16th local, 17:00Z = 06:00.
    expect(tradingDayKey(new Date('2026-12-15T16:59:00Z'), TZ, '06:00')).toBe('2026-12-15')
    expect(tradingDayKey(new Date('2026-12-15T17:00:00Z'), TZ, '06:00')).toBe('2026-12-16')
  })

  it('honours a custom start time edge', () => {
    // 05:59 local with a 04:00 start belongs to the current calendar day.
    expect(tradingDayKey(new Date('2026-12-15T16:59:00Z'), TZ, '04:00')).toBe('2026-12-16')
    // 03:59 local with a 04:00 start still belongs to the previous day.
    expect(tradingDayKey(new Date('2026-12-15T14:59:00Z'), TZ, '04:00')).toBe('2026-12-15')
  })

  it('rolls back across a month and year boundary', () => {
    // 2026-01-01 05:00 NZDT = 2025-12-31 16:00Z → trading day 2025-12-31.
    expect(tradingDayKey(new Date('2025-12-31T16:00:00Z'), TZ, '06:00')).toBe('2025-12-31')
    // 2026-03-01 05:00 NZDT = 2026-02-28 16:00Z → trading day 2026-02-28.
    expect(tradingDayKey(new Date('2026-02-28T16:00:00Z'), TZ, '06:00')).toBe('2026-02-28')
  })

  it('handles a DST change day through Intl (NZ DST starts 2026-09-27)', () => {
    // On 2026-09-27 Auckland is already NZDT (+13) by 06:00 local.
    expect(tradingDayKey(new Date('2026-09-26T16:59:00Z'), TZ, '06:00')).toBe('2026-09-26')
    expect(tradingDayKey(new Date('2026-09-26T17:00:00Z'), TZ, '06:00')).toBe('2026-09-27')
    // The previous day (NZST +12) is still the 26th locally at 11:00Z = 23:00.
    expect(tradingDayKey(new Date('2026-09-26T11:00:00Z'), TZ, '06:00')).toBe('2026-09-26')
  })
})

describe('lastCompletedTradingDayKey + isSalesPullDue', () => {
  it('at 06:05 returns the just-closed trading day', () => {
    // 06:05 local on the 16th (17:05Z on the 15th) → trading day 16th in
    // progress, so the just-closed one is the 15th.
    expect(lastCompletedTradingDayKey(new Date('2026-12-15T17:05:00Z'), TZ, '06:00')).toBe('2026-12-15')
  })

  it('before the trading-day start still points at the day before the open day', () => {
    // 05:00 local on the 16th (16:00Z on the 15th): current trading day is the
    // 15th (still open until 06:00), so the last completed one is the 14th.
    expect(lastCompletedTradingDayKey(new Date('2026-12-15T16:00:00Z'), TZ, '06:00')).toBe('2026-12-14')
  })

  it('isSalesPullDue uses the venue-local pull time', () => {
    // 06:04 local on the 16th (17:04Z on the 15th)
    expect(isSalesPullDue(new Date('2026-12-15T17:04:00Z'), TZ, '06:05')).toBe(false)
    // 06:05 local
    expect(isSalesPullDue(new Date('2026-12-15T17:05:00Z'), TZ, '06:05')).toBe(true)
    // Custom pull time 04:00
    expect(isSalesPullDue(new Date('2026-12-15T15:00:00Z'), TZ, '04:00')).toBe(true)
    expect(isSalesPullDue(new Date('2026-12-15T14:59:00Z'), TZ, '04:00')).toBe(false)
  })
})

describe('pull-time alert gate', () => {
  it('waits for pull time + the 15 minute grace window before calling a day overdue', () => {
    // 06:05 local on the 16th (17:05Z on the 15th) — due, but inside grace.
    expect(isSalesPullDue(new Date('2026-12-15T17:05:00Z'), TZ, '06:05')).toBe(true)
    expect(isSalesPullOverdue(new Date('2026-12-15T17:05:00Z'), TZ, '06:05')).toBe(false)
    // 06:19 local — still inside grace.
    expect(isSalesPullOverdue(new Date('2026-12-15T17:19:00Z'), TZ, '06:05')).toBe(false)
    // 06:20 local — 15 minutes after the pull time.
    expect(isSalesPullOverdue(new Date('2026-12-15T17:20:00Z'), TZ, '06:05')).toBe(true)
  })

  it('handles a late pull time without wrapping across midnight', () => {
    // Pull 23:50 + 15-min grace ends at 00:05 the next local day.
    // 23:55 local on the 15th (10:55Z): after the pull, still inside grace.
    expect(isSalesPullOverdue(new Date('2026-12-15T10:55:00Z'), TZ, '23:50')).toBe(false)
    // 12:00 local on the 16th (23:00Z on the 15th): nowhere near overdue.
    expect(isSalesPullOverdue(new Date('2026-12-15T23:00:00Z'), TZ, '23:50')).toBe(false)
    // 00:04 local on the 16th (11:04Z): final minute of grace.
    expect(isSalesPullOverdue(new Date('2026-12-15T11:04:00Z'), TZ, '23:50')).toBe(false)
    // 00:05 local on the 16th (11:05Z): grace reached (inclusive boundary).
    expect(isSalesPullOverdue(new Date('2026-12-15T11:05:00Z'), TZ, '23:50')).toBe(true)
    // Just after due.
    expect(isSalesPullOverdue(new Date('2026-12-15T11:06:00Z'), TZ, '23:50')).toBe(true)
  })

  it('keeps the evaluated day correct between midnight and the trading-day start', () => {
    // 00:05 local on the 16th (11:05Z): the last completed trading day is the
    // 14th (the 15th is still trading until 06:00) and its 06:05 pull is
    // already overdue — must not regress to the 13th.
    expect(salesPullHealthWindow(new Date('2026-12-15T11:05:00Z'), TZ, '06:00', '06:05')).toMatchObject({
      lastCompletedDay: '2026-12-14',
      evaluatedDay: '2026-12-14',
      overdue: true,
      due: true,
    })
    // 05:59 local on the 16th (16:59Z): same day, still overdue.
    expect(salesPullHealthWindow(new Date('2026-12-15T16:59:00Z'), TZ, '06:00', '06:05')).toMatchObject({
      lastCompletedDay: '2026-12-14',
      evaluatedDay: '2026-12-14',
      overdue: true,
    })
  })

  it('evaluates the previous day until the just-closed day pull is overdue', () => {
    // 06:02 local on the 16th: the 15th just closed at 06:00 but its 06:05
    // pull is not due yet — judge the 14th (already overdue).
    expect(salesPullHealthWindow(new Date('2026-12-15T17:02:00Z'), TZ, '06:00', '06:05')).toEqual({
      lastCompletedDay: '2026-12-15',
      evaluatedDay: '2026-12-14',
      overdue: false,
      due: false,
    })

    // Custom 08:00 pull time at 07:00 local → still the previous day.
    expect(salesPullHealthWindow(new Date('2026-12-15T18:00:00Z'), TZ, '06:00', '08:00')).toMatchObject({
      lastCompletedDay: '2026-12-15',
      evaluatedDay: '2026-12-14',
      overdue: false,
      due: false,
    })

    // 06:20 local → the just-closed day is now genuinely overdue.
    expect(salesPullHealthWindow(new Date('2026-12-15T17:20:00Z'), TZ, '06:00', '06:05')).toMatchObject({
      lastCompletedDay: '2026-12-15',
      evaluatedDay: '2026-12-15',
      overdue: true,
      due: true,
    })
  })
})

describe('date key helpers', () => {
  it('adds/subtracts calendar days across month and leap boundaries', () => {
    expect(addTradingDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addTradingDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(addTradingDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('derives the month start from a trading-day key, staying in the prior month before 06:00 on the 1st', () => {
    expect(monthStartKeyForTradingDay('2026-12-15')).toBe('2026-12-01')
    expect(monthStartKeyForTradingDay('2026-01-05')).toBe('2026-01-01')
    expect(monthStartKeyForTradingDay('2026-12-01')).toBe('2026-12-01')
    expect(monthStartKeyForTradingDay('2026-12-31')).toBe('2026-12-01')
    // 05:00 local on 1 Jan 2026 (NZDT) is still the 2025-12-31 trading day.
    const tradingKey = tradingDayKey(new Date('2025-12-31T16:00:00Z'), TZ, '06:00')
    expect(tradingKey).toBe('2025-12-31')
    expect(monthStartKeyForTradingDay(tradingKey)).toBe('2025-12-01')
    // From 06:00 local on the 1st it is the new month.
    expect(
      monthStartKeyForTradingDay(tradingDayKey(new Date('2025-12-31T17:00:00Z'), TZ, '06:00')),
    ).toBe('2026-01-01')
    expect(monthStartKeyForTradingDay('nope')).toBe('nope')
  })

  it('round-trips @db.Date values and validates keys', () => {
    expect(tradingDayKeyToDate('2026-12-15').toISOString()).toBe('2026-12-15T00:00:00.000Z')
    expect(dateToTradingDayKey(new Date('2026-12-15T00:00:00.000Z'))).toBe('2026-12-15')
    expect(isTradingDayKey('2026-12-15')).toBe(true)
    expect(isTradingDayKey('2026-02-30')).toBe(false)
    expect(isTradingDayKey('not-a-date')).toBe(false)
  })

  it('reports the venue-local clock from Intl, independent of server timezone', () => {
    const clock = venueLocalClock(new Date('2026-12-15T17:05:00Z'), TZ)
    expect(clock).toMatchObject({ dateKey: '2026-12-16', hour: 6, minute: 5, minutes: 365 })
  })
})

describe('caption + missing-day planner', () => {
  it('builds the plain-English trading-day caption', () => {
    expect(swiftPosTradingDayCaption('2026-12-15', '06:00')).toBe(
      'TRADING DAY 2026-12-15 · 06:00–06:00',
    )
    expect(swiftPosTradingDayCaption('2026-12-15', '04:30')).toBe(
      'TRADING DAY 2026-12-15 · 04:30–04:30',
    )
  })

  it('builds services-mode + closed-day captions (#495)', () => {
    expect(
      swiftPosServiceTradingDayCaption('2026-12-15', '11:30', '11:30–14:30, 17:00–21:00', '06:00'),
    ).toBe('TRADING DAY 2026-12-15 · SERVICES 11:30–14:30, 17:00–21:00 · DAY BOUNDARY 06:00')
    // Same first-open as the boundary: no redundant DAY BOUNDARY suffix.
    expect(swiftPosServiceTradingDayCaption('2026-12-15', '06:00', '06:00–21:00', '06:00')).toBe(
      'TRADING DAY 2026-12-15 · SERVICES 06:00–21:00',
    )
    expect(swiftPosClosedTradingDayCaption('2026-12-15')).toBe(
      'TRADING DAY 2026-12-15 · NO SERVICE HOURS TODAY',
    )
  })

  it('picks the newest missing day within the 7-day catch-up window', () => {
    const present = new Set(['2026-12-15', '2026-12-13'])
    expect(nextMissingTradingDay('2026-12-15', present)).toBe('2026-12-14')

    const complete = new Set([
      '2026-12-15', '2026-12-14', '2026-12-13', '2026-12-12',
      '2026-12-11', '2026-12-10', '2026-12-09',
    ])
    // Seven days covered → nothing older than 7 days is caught up.
    expect(nextMissingTradingDay('2026-12-15', complete)).toBeNull()
    expect(nextMissingTradingDay('2026-12-15', complete, 8)).toBe('2026-12-08')
  })
})

describe('backfill range helpers (#578)', () => {
  it('lists inclusive trading-day keys oldest first', () => {
    expect(tradingDayRangeKeys('2026-11-30', '2026-12-02')).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ])
    expect(tradingDayRangeKeys('2026-12-15', '2026-12-15')).toEqual(['2026-12-15'])
    expect(tradingDayRangeKeys('2026-12-02', '2026-11-30')).toEqual([])
    expect(tradingDayRangeKeys('2026-13-01', '2026-12-02')).toEqual([])
    expect(tradingDayRangeKeys('bad', '2026-12-02')).toEqual([])
  })

  it('validates the manual backfill range and 31-day cap', () => {
    expect(salesBackfillRangeError('2026-11-30', '2026-11-30')).toBeNull()
    // 1 Nov to 1 Dec inclusive = 31 days (the cap).
    expect(salesBackfillRangeError('2026-11-01', '2026-12-01')).toBeNull()
    expect(salesBackfillRangeError('2026-11-01', '2026-12-02')).toBe(
      'DATE RANGE TOO WIDE — 32 DAYS (MAX 31)',
    )
    expect(salesBackfillRangeError('2026-13-01', '2026-12-02')).toBe(
      'FROM MUST BE A YYYY-MM-DD DATE',
    )
    expect(salesBackfillRangeError('2026-12-02', '2026-02-30')).toBe(
      'TO MUST BE A YYYY-MM-DD DATE',
    )
    expect(salesBackfillRangeError('2026-12-02', '2026-11-30')).toBe(
      'FROM MUST NOT BE AFTER TO',
    )
  })

  it('bounds the backfill end date to the last completed trading day (#578)', () => {
    expect(salesBackfillClosedDayError('2026-12-15', '2026-12-15')).toBeNull()
    expect(salesBackfillClosedDayError('2026-12-14', '2026-12-15')).toBeNull()
    expect(salesBackfillClosedDayError('2026-12-16', '2026-12-15')).toBe(
      'TO MUST NOT BE AFTER 2026-12-15',
    )
    expect(salesBackfillClosedDayError('2027-01-15', '2026-12-15')).toBe(
      'TO MUST NOT BE AFTER 2026-12-15',
    )
    // Invalid/boundary-less inputs: malformed TO is still a date error; a
    // missing closed-day key leaves the bound to the route's venue resolution.
    expect(salesBackfillClosedDayError('2026-02-30', '2026-12-15')).toBe(
      'TO MUST BE A YYYY-MM-DD DATE',
    )
    expect(salesBackfillClosedDayError('2026-12-15', '')).toBeNull()
  })
})
