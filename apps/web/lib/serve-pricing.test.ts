import { describe, expect, it } from 'vitest'
import {
  cleanServePricePeriods,
  describeServePrice,
  effectiveServePrice,
  formatServePricePeriod,
  parseServePrice,
  type ServePricePeriodLike,
} from './serve-pricing'

const HAPPY_HOUR: ServePricePeriodLike[] = [
  { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
  { label: 'LATE', price: 8, dayOfWeek: 5, fromTime: '20:00', toTime: null },
]

describe('parseServePrice', () => {
  it('accepts null/blank, finite >= 0 numbers and numeric strings', () => {
    expect(parseServePrice(null)).toBeNull()
    expect(parseServePrice(undefined)).toBeNull()
    expect(parseServePrice('')).toBeNull()
    expect(parseServePrice(12.5)).toBe(12.5)
    expect(parseServePrice(' 10 ')).toBe(10)
    expect(parseServePrice(0)).toBe(0)
  })

  it('rejects negative, non-finite and non-numeric values', () => {
    expect(parseServePrice(-0.01)).toBeUndefined()
    expect(parseServePrice('abc')).toBeUndefined()
    expect(parseServePrice(Infinity)).toBeUndefined()
    expect(parseServePrice(NaN)).toBeUndefined()
    expect(parseServePrice(true)).toBeUndefined()
  })
})

describe('cleanServePricePeriods', () => {
  it('accepts omitted/null/[] as no periods', () => {
    expect(cleanServePricePeriods(undefined)).toEqual({ ok: true, periods: [] })
    expect(cleanServePricePeriods(null)).toEqual({ ok: true, periods: [] })
    expect(cleanServePricePeriods([])).toEqual({ ok: true, periods: [] })
  })

  it('normalises labels, sorts by day/time and assigns sortOrder', () => {
    const res = cleanServePricePeriods([
      { label: ' happy hour ', price: 9, dayOfWeek: 5, fromTime: '16:00', toTime: '' },
      { label: '', price: 0, dayOfWeek: 1, fromTime: '17:00', toTime: '18:00' },
      { price: 7, dayOfWeek: 1, fromTime: '09:00', toTime: null },
    ])
    expect(res.ok).toBe(true)
    expect(res.periods).toEqual([
      { label: null, price: 7, dayOfWeek: 1, fromTime: '09:00', toTime: null, sortOrder: 0 },
      { label: null, price: 0, dayOfWeek: 1, fromTime: '17:00', toTime: '18:00', sortOrder: 1 },
      { label: 'HAPPY HOUR', price: 9, dayOfWeek: 5, fromTime: '16:00', toTime: null, sortOrder: 2 },
    ])
  })

  it('rejects a non-list payload', () => {
    const res = cleanServePricePeriods('MON 16:00')
    expect(res).toEqual({ ok: false, periods: [], error: 'PRICE PERIODS MUST BE A LIST' })
  })

  it('rejects invalid days and times with the shared window rules', () => {
    expect(cleanServePricePeriods([{ price: 9, dayOfWeek: 7, fromTime: '16:00' }])).toMatchObject({
      ok: false,
      error: 'PRICE PERIOD DAY MUST BE 0–6 (SUN–SAT)',
    })
    expect(cleanServePricePeriods([{ price: 9, dayOfWeek: 1, fromTime: '9:00' }])).toMatchObject({
      ok: false,
      error: 'PRICE PERIOD FROM TIME MUST BE HH:MM',
    })
    expect(
      cleanServePricePeriods([{ price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '25:00' }]),
    ).toMatchObject({ ok: false, error: 'PRICE PERIOD TO TIME MUST BE HH:MM' })
    expect(
      cleanServePricePeriods([{ price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '16:00' }]),
    ).toMatchObject({ ok: false, error: 'PRICE PERIOD TO TIME MUST BE AFTER FROM TIME' })
    expect(
      cleanServePricePeriods([{ price: 9, dayOfWeek: 1, fromTime: '18:00', toTime: '16:00' }]),
    ).toMatchObject({ ok: false, error: 'PRICE PERIOD TO TIME MUST BE AFTER FROM TIME' })
  })

  it('rejects a negative or missing period price', () => {
    expect(cleanServePricePeriods([{ price: -1, dayOfWeek: 1, fromTime: '16:00' }])).toMatchObject({
      ok: false,
      error: 'PRICE PERIOD PRICE MUST BE A FINITE NUMBER ZERO OR MORE',
    })
    expect(cleanServePricePeriods([{ dayOfWeek: 1, fromTime: '16:00' }])).toMatchObject({
      ok: false,
      error: 'PRICE PERIOD PRICE MUST BE A FINITE NUMBER ZERO OR MORE',
    })
  })

  it('rejects duplicate (dayOfWeek, fromTime)', () => {
    const res = cleanServePricePeriods([
      { price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '17:00' },
      { price: 8, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
    ])
    expect(res).toMatchObject({ ok: false, error: 'DUPLICATE PRICE PERIOD' })
  })
})

describe('effectiveServePrice', () => {
  const serve = { price: 12.5, label: 'GLASS', productPrice: 15 }

  it('returns the matching PERIOD price and label', () => {
    expect(effectiveServePrice(serve, HAPPY_HOUR, 1, '16:00')).toEqual({
      price: 9,
      source: 'PERIOD',
      label: 'HAPPY HOUR',
    })
    expect(effectiveServePrice(serve, HAPPY_HOUR, 1, '17:30')).toEqual({
      price: 9,
      source: 'PERIOD',
      label: 'HAPPY HOUR',
    })
  })

  it('treats window boundaries as inclusive and uses venue-local input only', () => {
    expect(effectiveServePrice(serve, HAPPY_HOUR, 1, '15:59').source).toBe('SERVE')
    expect(effectiveServePrice(serve, HAPPY_HOUR, 1, '18:00').source).toBe('PERIOD')
    expect(effectiveServePrice(serve, HAPPY_HOUR, 1, '18:01').source).toBe('SERVE')
  })

  it('treats a null toTime as end of day', () => {
    expect(effectiveServePrice(serve, HAPPY_HOUR, 5, '20:00')).toEqual({
      price: 8,
      source: 'PERIOD',
      label: 'LATE',
    })
    expect(effectiveServePrice(serve, HAPPY_HOUR, 5, '23:59').source).toBe('PERIOD')
    expect(effectiveServePrice(serve, HAPPY_HOUR, 5, '23:58').price).toBe(8)
    expect(effectiveServePrice(serve, HAPPY_HOUR, 5, '19:59').source).toBe('SERVE')
  })

  it('does not apply a period on the wrong day', () => {
    expect(effectiveServePrice(serve, HAPPY_HOUR, 2, '16:30')).toEqual({
      price: 12.5,
      source: 'SERVE',
      label: 'GLASS',
    })
  })

  it('falls back PERIOD -> SERVE -> PRODUCT', () => {
    expect(effectiveServePrice({ price: null, label: 'GLASS', productPrice: 15 }, HAPPY_HOUR, 1, '16:30')).toEqual({
      price: 9,
      source: 'PERIOD',
      label: 'HAPPY HOUR',
    })
    expect(effectiveServePrice({ price: 12.5, label: 'GLASS', productPrice: 15 }, HAPPY_HOUR, 1, '12:00')).toEqual({
      price: 12.5,
      source: 'SERVE',
      label: 'GLASS',
    })
    expect(effectiveServePrice({ price: null, label: 'GLASS', productPrice: 15 }, HAPPY_HOUR, 1, '12:00')).toEqual({
      price: 15,
      source: 'PRODUCT',
      label: null,
    })
    expect(effectiveServePrice({ price: null, menuItem: { price: 18 } }, [], 1, '12:00')).toEqual({
      price: 18,
      source: 'PRODUCT',
      label: null,
    })
  })

  it('ignores malformed times/periods and missing product price safely', () => {
    expect(effectiveServePrice({ price: 12.5 }, HAPPY_HOUR, 1, 'noon').source).toBe('SERVE')
    expect(effectiveServePrice({ price: null }, [{ price: 9, dayOfWeek: 1, fromTime: 'bad' }], 1, '16:00')).toEqual({
      price: null,
      source: 'PRODUCT',
      label: null,
    })
  })

  it('resolves overlapping periods to the latest fromTime', () => {
    const periods: ServePricePeriodLike[] = [
      { label: 'ALL EVENING', price: 10, dayOfWeek: 1, fromTime: '17:00', toTime: '21:00' },
      { label: 'LATE', price: 7, dayOfWeek: 1, fromTime: '19:00', toTime: '21:00' },
    ]
    expect(effectiveServePrice(serve, periods, 1, '19:30')).toEqual({
      price: 7,
      source: 'PERIOD',
      label: 'LATE',
    })
  })
})

describe('describeServePrice / formatServePricePeriod', () => {
  it('formats a period with label, day, time and money', () => {
    expect(formatServePricePeriod(HAPPY_HOUR[0])).toBe('HAPPY HOUR MON 16:00–18:00 $9.00')
    expect(formatServePricePeriod(HAPPY_HOUR[1])).toBe('LATE FRI 20:00–23:59 $8.00')
  })

  it('appends serve price and sorted periods, null when neither is set', () => {
    expect(describeServePrice({})).toBeNull()
    expect(describeServePrice({ price: 12.5 })).toBe('$12.50')
    expect(describeServePrice({ price: 12.5, pricePeriods: HAPPY_HOUR })).toBe(
      '$12.50 · HAPPY HOUR MON 16:00–18:00 $9.00 · LATE FRI 20:00–23:59 $8.00',
    )
    expect(describeServePrice({ pricePeriods: [HAPPY_HOUR[1]] })).toBe('LATE FRI 20:00–23:59 $8.00')
  })
})
