import { describe, expect, it } from 'vitest'
import {
  SALES_PACE_ASSUMPTION,
  SALES_PACE_SERVICE_ASSUMPTION,
  buildHourlySalesSeries,
  computeBudgetAchievement,
  computeSalesPace,
  computeWholeMonthBudget,
  monthToDateCaption,
  parseHourBucket,
  parseSalesPacePayload,
  salesPaceAssumption,
  salesPaceElapsedCaption,
  summariseFutureHours,
  tradingDayElapsedFraction,
  type SalesPaceOpenHours,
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
    expect(result.budgetAchievedPercent).toBeNull()
    expect(result.actual).toBe(500)
  })

  it('returns ZERO_BUDGET for a real zero budget without percentages', () => {
    const result = computeSalesPace({ actualGross: 125.5, budgetAmount: 0, elapsedFraction: 0.5 })
    expect(result.status).toBe('ZERO_BUDGET')
    expect(result.budget).toBe(0)
    expect(result.expectedToDate).toBe(0)
    expect(result.variance).toBe(125.5)
    expect(result.variancePercent).toBeNull()
    expect(result.budgetAchievedPercent).toBeNull()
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
      budgetAchievedPercent: 60,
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

describe('computeBudgetAchievement (#442)', () => {
  it('compares actual gross against the full budget (below, above, exact)', () => {
    const below = computeBudgetAchievement({ actualGross: 600, budgetAmount: 1000 })
    expect(below).toEqual({
      status: 'BELOW',
      actual: 600,
      budget: 1000,
      variance: -400,
      variancePercent: -40,
      achievedPercent: 60,
      remaining: 400,
    })

    const above = computeBudgetAchievement({ actualGross: 1200, budgetAmount: 1000 })
    expect(above).toEqual({
      status: 'ABOVE',
      actual: 1200,
      budget: 1000,
      variance: 200,
      variancePercent: 20,
      achievedPercent: 120,
      remaining: -200,
    })

    const exact = computeBudgetAchievement({ actualGross: 1000, budgetAmount: 1000 })
    expect(exact).toEqual({
      status: 'ON_TARGET',
      actual: 1000,
      budget: 1000,
      variance: 0,
      variancePercent: 0,
      achievedPercent: 100,
      remaining: 0,
    })
  })

  it('handles no budget and a real zero budget without dividing by zero', () => {
    const noBudget = computeBudgetAchievement({ actualGross: 500.555, budgetAmount: null })
    expect(noBudget).toEqual({
      status: 'NO_BUDGET',
      actual: 500.56,
      budget: null,
      variance: null,
      variancePercent: null,
      achievedPercent: null,
      remaining: null,
    })

    const zero = computeBudgetAchievement({ actualGross: 125.5, budgetAmount: 0 })
    expect(zero).toEqual({
      status: 'ZERO_BUDGET',
      actual: 125.5,
      budget: 0,
      variance: 125.5,
      variancePercent: null,
      achievedPercent: null,
      remaining: -125.5,
    })
  })

  it('rounds money and percentages to 2dp and ignores non-finite actual input', () => {
    const result = computeBudgetAchievement({ actualGross: 250.005, budgetAmount: 800.004 })
    expect(result.actual).toBe(250.01)
    expect(result.budget).toBe(800)
    expect(result.variance).toBe(-549.99)
    expect(result.variancePercent).toBe(-68.75)
    expect(result.achievedPercent).toBe(31.25)
    expect(result.remaining).toBe(549.99)

    const nan = computeBudgetAchievement({ actualGross: Number.NaN, budgetAmount: 500 })
    expect(nan.actual).toBe(0)
    expect(nan.status).toBe('BELOW')
    expect(nan.variance).toBe(-500)
  })
})

describe('monthToDateCaption (#442)', () => {
  it('formats the venue-local range as day + short month', () => {
    expect(monthToDateCaption('2026-12-01', '2026-12-15')).toBe('1 DEC – 15 DEC')
    expect(monthToDateCaption('2026-01-01', '2026-01-01')).toBe('1 JAN – 1 JAN')
    expect(monthToDateCaption('2026-09-01', '2026-09-09')).toBe('1 SEP – 9 SEP')
  })

  it('falls back to raw keys for malformed input', () => {
    expect(monthToDateCaption('nope', '2026-12-15')).toBe('nope – 2026-12-15')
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

  it('flags only hours after currentHour as future, and none when currentHour is null', () => {
    const series = buildHourlySalesSeries([], { currentHour: 11 })
    expect(series.filter((b) => b.isFuture).map((b) => b.hour)).toEqual([
      12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
    ])
    expect(series[11].isCurrent).toBe(true)
    expect(series[11].isFuture).toBe(false)

    const midnight = buildHourlySalesSeries([], { currentHour: 0 })
    expect(midnight[0].isFuture).toBe(false)
    expect(midnight[1].isFuture).toBe(true)
    expect(midnight.filter((b) => b.isFuture)).toHaveLength(23)

    const late = buildHourlySalesSeries([], { currentHour: 23 })
    expect(late.some((b) => b.isFuture)).toBe(false)

    const open = buildHourlySalesSeries([], { currentHour: null })
    expect(open.some((b) => b.isFuture)).toBe(false)
    const absent = buildHourlySalesSeries([])
    expect(absent.some((b) => b.isFuture)).toBe(false)
  })
})

describe('summariseFutureHours', () => {
  it('lists non-zero future buckets in order with gross and receipts totals', () => {
    const series = buildHourlySalesSeries(
      [
        { key: '9', label: '09', gross: 100, net: 87, receipts: 2, qty: 3 },
        { key: '12', label: '12', gross: 50, net: 43, receipts: 1, qty: 1 },
        { key: '16', label: '16', gross: 80.25, net: 70, receipts: 2, qty: 4 },
        { key: '18', label: '18', gross: 20, net: 17, receipts: 1, qty: 1 },
      ],
      { currentHour: 11 },
    )
    const summary = summariseFutureHours(series)
    expect(summary.hours).toEqual([
      { hour: 12, label: '12', gross: 50, receipts: 1 },
      { hour: 16, label: '16', gross: 80.25, receipts: 2 },
      { hour: 18, label: '18', gross: 20, receipts: 1 },
    ])
    expect(summary.gross).toBe(150.25)
    expect(summary.receipts).toBe(4)
  })

  it('ignores zero-valued future rows and elapsed hours', () => {
    const series = buildHourlySalesSeries(
      [
        { key: '6', label: '06', gross: 90, net: 78, receipts: 3, qty: 3 },
        { key: '12', label: '12', gross: 300, net: 260, receipts: 5, qty: 8 },
      ],
      { currentHour: 11 },
    )
    const summary = summariseFutureHours(series)
    expect(summary.hours).toEqual([{ hour: 12, label: '12', gross: 300, receipts: 5 }])
    expect(summary.gross).toBe(300)
    expect(summary.receipts).toBe(5)

    const noFuture = summariseFutureHours(buildHourlySalesSeries([], { currentHour: null }))
    expect(noFuture).toEqual({ hours: [], gross: 0, receipts: 0 })

    const zeroFuture = summariseFutureHours(
      buildHourlySalesSeries(
        [{ key: '20', label: '20', gross: 0, net: 0, receipts: 0, qty: 0 }],
        { currentHour: 11 },
      ),
    )
    expect(zeroFuture).toEqual({ hours: [], gross: 0, receipts: 0 })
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
      monthToDate: {
        from: '2026-12-01',
        to: '2026-12-15',
        budgetAmount: '20000.555',
        actualGross: 9500.5,
        salesOk: true,
        salesPartial: true,
      },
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
    expect(parsed?.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: null,
      budgetAmount: 20000.56,
      monthTarget: null,
      monthAllocated: null,
      actualGross: 9500.5,
      salesOk: true,
      salesPartial: true,
    })
  })

  it('parses the additive whole-month figures and nulls them when absent or malformed (#624)', () => {
    const parsed = parseSalesPacePayload({
      hourly: [],
      budgetAccess: true,
      monthToDate: {
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-12-31',
        budgetAmount: 20000,
        monthTarget: '27999.999',
        monthAllocated: 28500.555,
        actualGross: 9500,
        salesOk: true,
      },
    })
    expect(parsed?.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: '2026-12-31',
      budgetAmount: 20000,
      monthTarget: 28000,
      monthAllocated: 28500.56,
      actualGross: 9500,
      salesOk: true,
    })

    const malformed = parseSalesPacePayload({
      hourly: [],
      budgetAccess: true,
      monthToDate: {
        from: '2026-12-01',
        to: '2026-12-15',
        monthEnd: '2026-13-40',
        monthTarget: 'x',
        monthAllocated: null,
        budgetAmount: 20000,
        actualGross: 9500,
        salesOk: true,
      },
    })
    expect(malformed?.monthToDate).toMatchObject({
      monthEnd: null,
      monthTarget: null,
      monthAllocated: null,
    })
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
    expect(parsed?.monthToDate).toBeNull()
  })

  it('tolerates malformed monthToDate blocks and keeps null/garbage amounts nullable', () => {
    const base = { hourly: [], budgetAccess: true }
    expect(parseSalesPacePayload({ ...base, monthToDate: 'nope' })?.monthToDate).toBeNull()
    expect(
      parseSalesPacePayload({ ...base, monthToDate: { from: 'not-a-date', to: '2026-12-15' } })
        ?.monthToDate,
    ).toBeNull()
    expect(
      parseSalesPacePayload({ ...base, monthToDate: { from: '2026-12-01' } })?.monthToDate,
    ).toBeNull()

    const nulls = parseSalesPacePayload({
      ...base,
      monthToDate: {
        from: '2026-12-01',
        to: '2026-12-15',
        budgetAmount: null,
        actualGross: 'x',
        salesOk: false,
      },
    })
    expect(nulls?.monthToDate).toEqual({
      from: '2026-12-01',
      to: '2026-12-15',
      monthEnd: null,
      budgetAmount: null,
      monthTarget: null,
      monthAllocated: null,
      actualGross: null,
      salesOk: false,
    })
  })
})

describe('computeWholeMonthBudget (#624)', () => {
  const base = {
    from: '2026-12-01',
    to: '2026-12-15',
    monthEnd: '2026-12-31',
    budgetAmount: 20000,
    actualGross: 9500,
    salesOk: true,
  }

  it('computes % achieved and $ remaining against the whole-month target', () => {
    const whole = computeWholeMonthBudget({
      ...base,
      monthTarget: 28000,
      monthAllocated: 28000,
    })
    expect(whole).not.toBeNull()
    expect(whole).toMatchObject({
      target: 28000,
      allocated: 28000,
      allocatedDiffers: false,
      achievedPercent: 33.93,
      remaining: 18500,
    })
    expect(whole?.achievement?.status).toBe('BELOW')
    expect(whole?.achievement?.variance).toBe(-18500)
  })

  it('flags when the allocated total differs from the target', () => {
    const whole = computeWholeMonthBudget({
      ...base,
      monthTarget: 28000,
      monthAllocated: 29000,
    })
    expect(whole?.allocatedDiffers).toBe(true)
    // % achieved and remaining stay against the target, not the allocated total.
    expect(whole?.achievedPercent).toBe(33.93)
    expect(whole?.remaining).toBe(18500)
  })

  it('treats a zero target as zero budget (no %) and still flags a non-zero allocated total', () => {
    const whole = computeWholeMonthBudget({
      ...base,
      monthTarget: 0,
      monthAllocated: 5000,
    })
    expect(whole?.target).toBe(0)
    expect(whole?.allocated).toBe(5000)
    expect(whole?.allocatedDiffers).toBe(true)
    expect(whole?.achievement?.status).toBe('ZERO_BUDGET')
    expect(whole?.achievedPercent).toBeNull()
    expect(whole?.remaining).toBe(-9500)
  })

  it('returns a negative remaining when sales are above the target', () => {
    const whole = computeWholeMonthBudget({
      ...base,
      actualGross: 30000,
      monthTarget: 28000,
      monthAllocated: 28000,
    })
    expect(whole?.remaining).toBe(-2000)
    expect(whole?.achievedPercent).toBe(107.14)
    expect(whole?.achievement?.status).toBe('ABOVE')
  })

  it('omits % and remaining when sales are missing or unavailable', () => {
    const failed = computeWholeMonthBudget({
      ...base,
      actualGross: null,
      salesOk: false,
      monthTarget: 28000,
      monthAllocated: 29000,
    })
    expect(failed?.target).toBe(28000)
    expect(failed?.allocated).toBe(29000)
    expect(failed?.allocatedDiffers).toBe(true)
    expect(failed?.achievement).toBeNull()
    expect(failed?.achievedPercent).toBeNull()
    expect(failed?.remaining).toBeNull()
  })

  it('returns null without whole-month figures (legacy payloads) and tolerates a missing target', () => {
    expect(
      computeWholeMonthBudget({ ...base, monthTarget: null, monthAllocated: null }),
    ).toBeNull()
    expect(computeWholeMonthBudget(null)).toBeNull()
    const allocatedOnly = computeWholeMonthBudget({
      ...base,
      monthTarget: null,
      monthAllocated: 29000,
    })
    expect(allocatedOnly).toMatchObject({
      target: null,
      allocated: 29000,
      allocatedDiffers: false,
      achievedPercent: null,
      remaining: null,
    })
  })
})

describe('open-hours pacing payload + helpers (#495)', () => {
  const serviceHours: SalesPaceOpenHours = {
    mode: 'SERVICES',
    configured: true,
    closed: false,
    windows: [
      { startMins: 690, endMins: 870, names: ['LUNCH'] },
      { startMins: 1020, endMins: 1260, names: ['DINNER'] },
    ],
    totalMinutes: 420,
    elapsedOpenMinutes: 60,
    firstOpen: '11:30',
    lastClose: '21:00',
    caption: '11:30–14:30, 17:00–21:00',
  }

  it('parses the additive openHours block and tolerates legacy payloads', () => {
    const parsed = parseSalesPacePayload({
      hourly: [],
      elapsedFraction: 0.25,
      tradingDayStart: '11:30',
      openHours: serviceHours,
      budgetAccess: true,
    })
    expect(parsed?.openHours).toEqual(serviceHours)

    const legacy = parseSalesPacePayload({
      hourly: [],
      elapsedFraction: 0.5,
      tradingDayStart: '06:00',
    })
    expect(legacy?.openHours).toBeNull()
    expect(parseSalesPacePayload({ hourly: [], openHours: 'nope' })?.openHours).toBeNull()
    expect(parseSalesPacePayload({ hourly: [], openHours: { mode: 'WAT' } })?.openHours).toBeNull()
  })

  it('normalises malformed openHours windows and clamps values', () => {
    const parsed = parseSalesPacePayload({
      hourly: [],
      openHours: {
        mode: 'services',
        configured: true,
        closed: false,
        windows: [
          null,
          { startMins: -1, endMins: 60 },
          { startMins: 60, endMins: 60 },
          { startMins: '1020', endMins: '1260', names: ['DINNER', '', 5] },
        ],
        totalMinutes: -10,
        elapsedOpenMinutes: 30.6,
        firstOpen: 'bad',
        lastClose: '21:00',
        caption: ' DINNER ',
      },
    })
    expect(parsed?.openHours).toEqual({
      mode: 'SERVICES',
      configured: true,
      closed: false,
      windows: [{ startMins: 1020, endMins: 1260, names: ['DINNER'] }],
      totalMinutes: 0,
      elapsedOpenMinutes: 31,
      firstOpen: null,
      lastClose: '21:00',
      caption: 'DINNER',
    })
  })

  it('drops windows for CLOSED/FALLBACK and defaults missing fields', () => {
    const closed = parseSalesPacePayload({
      hourly: [],
      openHours: {
        mode: 'CLOSED',
        configured: true,
        closed: true,
        windows: [{ startMins: 0, endMins: 60 }],
      },
    })
    expect(closed?.openHours?.windows).toEqual([])
    expect(closed?.openHours?.mode).toBe('CLOSED')
    expect(closed?.openHours?.closed).toBe(true)

    const fallback = parseSalesPacePayload({ hourly: [], openHours: { mode: 'FALLBACK' } })
    expect(fallback?.openHours).toEqual({
      mode: 'FALLBACK',
      configured: false,
      closed: false,
      windows: [],
      totalMinutes: 0,
      elapsedOpenMinutes: 0,
      firstOpen: null,
      lastClose: null,
      caption: '',
    })
  })

  it('picks the assumption + elapsed caption from the open-hours mode', () => {
    expect(SALES_PACE_SERVICE_ASSUMPTION).toContain('SERVICE HOURS')
    expect(salesPaceAssumption(serviceHours)).toBe(SALES_PACE_SERVICE_ASSUMPTION)
    expect(salesPaceAssumption(null)).toBe(SALES_PACE_ASSUMPTION)
    expect(salesPaceAssumption({ ...serviceHours, mode: 'CLOSED', closed: true })).toBe(
      SALES_PACE_ASSUMPTION,
    )
    expect(
      salesPaceElapsedCaption({
        openHours: serviceHours,
        elapsedFraction: 0.5,
        nowClock: '15:00',
        tradingDayStart: '11:30',
      }),
    ).toBe('50% ELAPSED AS OF 15:00 (SERVICES 11:30–14:30, 17:00–21:00)')
    expect(
      salesPaceElapsedCaption({
        openHours: null,
        elapsedFraction: 0.25,
        nowClock: '',
        tradingDayStart: '06:00',
      }),
    ).toBe('25% ELAPSED AS OF — (06:00 START)')
    // A SERVICES block without a caption falls back to the trading-day start wording.
    expect(
      salesPaceElapsedCaption({
        openHours: { ...serviceHours, caption: '' },
        elapsedFraction: 0.1,
        nowClock: '11:40',
        tradingDayStart: '11:30',
      }),
    ).toBe('10% ELAPSED AS OF 11:40 (11:30 START)')
  })
})
