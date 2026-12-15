import { describe, expect, it } from 'vitest'
import {
  SALES_PACE_ASSUMPTION,
  buildHourlySalesSeries,
  computeSalesPace,
  parseHourBucket,
  parseSalesPacePayload,
  tradingDayElapsedFraction,
} from './sales-pace'

const TZ = 'Pacific/Auckland' // NZDT (+13) in December

describe('tradingDayElapsedFraction', () => {
  it('measures elapsed fraction of the 24 h trading day from the venue start', () => {
    // 06:00 local on 15 Dec (NZDT) = 17:00Z on 14 Dec.
    expect(tradingDayElapsedFraction(new Date('2026-12-14T17:00:00Z'), TZ, '06:00')).toBe(0)
    // 18:00 local = 05:00Z on 15 Dec → halfway through a 06:00 start.
    expect(tradingDayElapsedFraction(new Date('2026-12-15T05:00:00Z'), TZ, '06:00')).toBe(0.5)
    // 05:59 local next morning = 16:59Z on 15 Dec → 1439/1440 of the trading day.
    expect(tradingDayElapsedFraction(new Date('2026-12-15T16:59:00Z'), TZ, '06:00')).toBeCloseTo(
      1439 / 1440,
      10,
    )
  })

  it('honours a custom trading-day start and clamps bad input', () => {
    // 07:00 local with an 08:00 start → 23 / 24 elapsed.
    expect(tradingDayElapsedFraction(new Date('2026-12-14T18:00:00Z'), TZ, '08:00')).toBeCloseTo(
      23 / 24,
      10,
    )
    expect(tradingDayElapsedFraction(new Date('invalid'), TZ, '06:00')).toBe(0)
    expect(tradingDayElapsedFraction(new Date('2026-12-15T05:00:00Z'), TZ, 'nonsense')).toBe(0.5)
  })

  it('handles NZST (winter offset, UTC+12) and a 00:00 start boundary', () => {
    // July is NZST (UTC+12): 00:00Z = 12:00 local → 6 h into a 06:00 trading day.
    expect(tradingDayElapsedFraction(new Date('2026-07-15T00:00:00Z'), TZ, '06:00')).toBe(0.25)
    // 06:00 local on 15 Jul NZST = 18:00Z on 14 Jul → start of the trading day.
    expect(tradingDayElapsedFraction(new Date('2026-07-14T18:00:00Z'), TZ, '06:00')).toBe(0)
    // 05:59 local next morning = 17:59Z on 14 Jul → end boundary.
    expect(tradingDayElapsedFraction(new Date('2026-07-14T17:59:00Z'), TZ, '06:00')).toBeCloseTo(
      1439 / 1440,
      10,
    )

    // A 00:00 start: local midnight is elapsed 0, local noon is 0.5, 23:59 is 1439/1440.
    expect(tradingDayElapsedFraction(new Date('2026-07-14T12:00:00Z'), TZ, '00:00')).toBe(0)
    expect(tradingDayElapsedFraction(new Date('2026-07-15T00:00:00Z'), TZ, '00:00')).toBe(0.5)
    expect(tradingDayElapsedFraction(new Date('2026-07-15T11:59:00Z'), TZ, '00:00')).toBeCloseTo(
      1439 / 1440,
      10,
    )
  })

  it('states the linear pace assumption', () => {
    expect(SALES_PACE_ASSUMPTION).toContain('LINEAR PACE')
  })
})

describe('computeSalesPace', () => {
  it('returns NO_BUDGET when there is no budget day (null)', () => {
    const result = computeSalesPace({ actualGross: 500, budgetAmount: null, elapsedFraction: 0.5 })
    expect(result.status).toBe('NO_BUDGET')
    expect(result.budget).toBeNull()
    expect(result.expectedToDate).toBeNull()
    expect(result.variance).toBeNull()
    expect(result.variancePercent).toBeNull()
    expect(result.budgetUsedPercent).toBeNull()
    expect(result.actual).toBe(500)
  })

  it('returns ZERO_BUDGET for a real zero budget without percentages', () => {
    const result = computeSalesPace({ actualGross: 125.5, budgetAmount: 0, elapsedFraction: 0.5 })
    expect(result.status).toBe('ZERO_BUDGET')
    expect(result.budget).toBe(0)
    expect(result.expectedToDate).toBe(0)
    expect(result.variance).toBe(125.5)
    expect(result.variancePercent).toBeNull()
    expect(result.budgetUsedPercent).toBeNull()
    expect(result.remaining).toBe(-125.5)
  })

  it('marks AHEAD, BEHIND and ON_TRACK against the linearly expected-to-date budget', () => {
    const ahead = computeSalesPace({ actualGross: 600, budgetAmount: 1000, elapsedFraction: 0.5 })
    expect(ahead).toMatchObject({
      status: 'AHEAD',
      budget: 1000,
      expectedToDate: 500,
      variance: 100,
      variancePercent: 20,
      budgetUsedPercent: 60,
      remaining: 400,
    })

    const behind = computeSalesPace({ actualGross: 400, budgetAmount: 1000, elapsedFraction: 0.5 })
    expect(behind.status).toBe('BEHIND')
    expect(behind.variance).toBe(-100)
    expect(behind.variancePercent).toBe(-20)

    const onTrack = computeSalesPace({ actualGross: 520, budgetAmount: 1000, elapsedFraction: 0.5 })
    expect(onTrack.status).toBe('ON_TRACK')
    expect(onTrack.variance).toBe(20)
    expect(onTrack.variancePercent).toBe(4)
  })

  it('treats the ±5% band edges as ON_TRACK', () => {
    expect(
      computeSalesPace({ actualGross: 525, budgetAmount: 1000, elapsedFraction: 0.5 }).status,
    ).toBe('ON_TRACK')
    expect(
      computeSalesPace({ actualGross: 526, budgetAmount: 1000, elapsedFraction: 0.5 }).status,
    ).toBe('AHEAD')
    expect(
      computeSalesPace({ actualGross: 475, budgetAmount: 1000, elapsedFraction: 0.5 }).status,
    ).toBe('ON_TRACK')
    expect(
      computeSalesPace({ actualGross: 474, budgetAmount: 1000, elapsedFraction: 0.5 }).status,
    ).toBe('BEHIND')
  })

  it('clamps the elapsed fraction and handles zero elapsed / end of day', () => {
    const clampedHigh = computeSalesPace({
      actualGross: 900,
      budgetAmount: 1000,
      elapsedFraction: 1.5,
    })
    expect(clampedHigh.elapsedFraction).toBe(1)
    expect(clampedHigh.expectedToDate).toBe(1000)
    expect(clampedHigh.variance).toBe(-100)
    expect(clampedHigh.status).toBe('BEHIND')

    const clampedLow = computeSalesPace({
      actualGross: 250,
      budgetAmount: 1000,
      elapsedFraction: -0.2,
    })
    expect(clampedLow.elapsedFraction).toBe(0)
    expect(clampedLow.expectedToDate).toBe(0)
    expect(clampedLow.variance).toBe(250)
    expect(clampedLow.variancePercent).toBeNull()
    expect(clampedLow.status).toBe('AHEAD')

    const zeroDayStart = computeSalesPace({
      actualGross: 0,
      budgetAmount: 1000,
      elapsedFraction: 0,
    })
    expect(zeroDayStart.expectedToDate).toBe(0)
    expect(zeroDayStart.variance).toBe(0)
    expect(zeroDayStart.variancePercent).toBeNull()
    expect(zeroDayStart.status).toBe('ON_TRACK')

    const endOfDay = computeSalesPace({
      actualGross: 1000,
      budgetAmount: 1000,
      elapsedFraction: 1,
    })
    expect(endOfDay.status).toBe('ON_TRACK')
    expect(endOfDay.expectedToDate).toBe(1000)
  })

  it('rounds money to 2dp and ignores non-finite actual input', () => {
    const result = computeSalesPace({
      actualGross: Number.NaN,
      budgetAmount: 333.335,
      elapsedFraction: 0.333,
    })
    expect(result.actual).toBe(0)
    expect(result.budget).toBe(333.34)
    expect(result.expectedToDate).toBe(111)
    expect(result.variance).toBe(-111)
  })
})

describe('buildHourlySalesSeries', () => {
  it('fills 24 chronological hour buckets and highlights the current hour', () => {
    const series = buildHourlySalesSeries(
      [
        { key: '0', label: '00:00', gross: 10, net: 8.7, receipts: 1, qty: 2 },
        { key: '06', label: '', gross: 100, net: 86.96, receipts: 5, qty: 8 },
        { key: '12:00', label: '', gross: 250.5, net: 217.83, receipts: 10, qty: 16 },
      ],
      { currentHour: 12 },
    )
    expect(series).toHaveLength(24)
    expect(series.map((b) => b.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i))
    expect(series[0]).toMatchObject({ label: '00', gross: 10, net: 8.7, receipts: 1, qty: 2 })
    expect(series[6]).toMatchObject({ label: '06', gross: 100, receipts: 5 })
    expect(series[12]).toMatchObject({ label: '12', gross: 250.5, isCurrent: true })
    expect(series.filter((b) => b.isCurrent)).toHaveLength(1)
    expect(series[11].isCurrent).toBe(false)
  })

  it('sums duplicate hours, tolerates range labels and drops junk rows', () => {
    const series = buildHourlySalesSeries(
      [
        { key: '6', label: '', gross: 40, net: 34.78, receipts: 2, qty: 2 },
        { key: '6:00-7:00', label: '', gross: 60, net: 52.17, receipts: 3, qty: 4 },
        { key: 'not-an-hour', label: 'x', gross: 999, net: 0, receipts: 0, qty: 0 },
        { key: '24', label: '', gross: 999, net: 0, receipts: 0, qty: 0 },
      ],
      { currentHour: null },
    )
    expect(series[6]).toMatchObject({ gross: 100, net: 86.95, receipts: 5, qty: 6 })
    expect(series.some((b) => b.isCurrent)).toBe(false)
    expect(series.reduce((sum, b) => sum + b.gross, 0)).toBe(100)
  })

  it('parses hour keys strictly as 0-23', () => {
    expect(parseHourBucket('0')).toBe(0)
    expect(parseHourBucket(23)).toBe(23)
    expect(parseHourBucket('06')).toBe(6)
    expect(parseHourBucket('6:00')).toBe(6)
    expect(parseHourBucket('06:00-07:00')).toBe(6)
    expect(parseHourBucket('24')).toBeNull()
    expect(parseHourBucket('-1')).toBeNull()
    expect(parseHourBucket('abc')).toBeNull()
    expect(parseHourBucket(null)).toBeNull()
  })
})

describe('parseSalesPacePayload', () => {
  it('normalises a valid rate payload and clamps values', () => {
    const parsed = parseSalesPacePayload({
      hourly: [
        { key: '9', label: '09', gross: '12.5', receipts: 1 },
        { key: '', gross: 4 },
        null,
      ],
      hourTruncated: false,
      hourPartial: false,
      hourOk: true,
      locationPartial: false,
      currentHour: 9,
      nowClock: '09:30',
      elapsedFraction: 1.7,
      tradingDayStart: '06:00',
      budgetAccess: true,
      budget: { date: '2026-12-15', amount: 1234.567 },
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.hourly).toEqual([
      {
        key: '9',
        label: '09',
        gross: 12.5,
        net: 0,
        gst: 0,
        receipts: 1,
        qty: 0,
        avg: null,
      },
    ])
    expect(parsed?.elapsedFraction).toBe(1)
    expect(parsed?.budget).toEqual({ date: '2026-12-15', amount: 1234.57 })
    expect(parsed?.currentHour).toBe(9)
    expect(parsed?.budgetAccess).toBe(true)
  })

  it('returns null for missing/malformed payloads and nulls invalid optional fields', () => {
    expect(parseSalesPacePayload(null)).toBeNull()
    expect(parseSalesPacePayload('nope')).toBeNull()
    const parsed = parseSalesPacePayload({
      hourly: 'nope',
      currentHour: 99,
      budget: { date: '2026-12-15', amount: 'x' },
      budgetAccess: false,
      elapsedFraction: -5,
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.hourly).toEqual([])
    expect(parsed?.currentHour).toBeNull()
    expect(parsed?.budget).toBeNull()
    expect(parsed?.budgetAccess).toBe(false)
    expect(parsed?.elapsedFraction).toBe(0)
    expect(parsed?.tradingDayStart).toBe('06:00')
  })
})
