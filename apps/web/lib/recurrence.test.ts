import { describe, expect, it } from 'vitest'
import { describeRecurrence, expandRrule, occurrenceDurationMs } from '@/lib/recurrence'

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const stamp = (d: Date) => d.toISOString().slice(0, 10)

describe('expandRrule', () => {
  it('expands a daily rule every N days inside the window', () => {
    const out = expandRrule(day('2026-11-01'), 'FREQ=DAILY;INTERVAL=2', day('2026-11-01'), day('2026-11-07'))
    expect(out.map(stamp)).toEqual(['2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07'])
  })

  it('expands weekly BYDAY occurrences', () => {
    const out = expandRrule(
      day('2026-11-02'), // Monday
      'FREQ=WEEKLY;BYDAY=MO,WE',
      day('2026-11-01'),
      day('2026-11-15'),
    )
    expect(out.map(stamp)).toEqual([
      '2026-11-02',
      '2026-11-04',
      '2026-11-09',
      '2026-11-11',
    ])
  })

  it('honours UNTIL', () => {
    const out = expandRrule(
      day('2026-11-01'),
      'FREQ=DAILY;UNTIL=20261103',
      day('2026-11-01'),
      day('2026-11-10'),
    )
    expect(out.map(stamp)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03'])
  })

  it('includes the UNTIL day for a timed series (date-only = end of day)', () => {
    const out = expandRrule(
      new Date('2026-11-01T09:00:00.000Z'),
      'FREQ=DAILY;UNTIL=20261103',
      day('2026-11-01'),
      day('2026-11-10'),
    )
    expect(out.map((d) => d.toISOString())).toEqual([
      '2026-11-01T09:00:00.000Z',
      '2026-11-02T09:00:00.000Z',
      '2026-11-03T09:00:00.000Z',
    ])
  })

  it('counts from the series start, not from the window', () => {
    const out = expandRrule(
      day('2026-11-01'),
      'FREQ=DAILY;COUNT=3',
      day('2026-11-02'),
      day('2026-11-10'),
    )
    expect(out.map(stamp)).toEqual(['2026-11-02', '2026-11-03'])
  })

  it('returns nothing when a finite series ended before the window', () => {
    const out = expandRrule(
      day('2026-01-01'),
      'FREQ=WEEKLY;COUNT=2',
      day('2026-11-01'),
      day('2026-11-30'),
    )
    expect(out).toEqual([])
  })

  it('keeps an infinite rule bounded by the window', () => {
    const out = expandRrule(
      day('2026-01-01'),
      'FREQ=WEEKLY;BYDAY=MO',
      day('2026-11-01'),
      day('2026-11-30'),
    )
    expect(out.length).toBe(5)
    expect(out.every((d) => d >= day('2026-11-01') && d <= day('2026-11-30'))).toBe(true)
  })

  it('still expands monthly and yearly (iCal importer parity)', () => {
    const monthly = expandRrule(
      day('2026-01-15'),
      'FREQ=MONTHLY;INTERVAL=2',
      day('2026-01-01'),
      day('2026-07-31'),
    )
    expect(monthly.map(stamp)).toEqual(['2026-01-15', '2026-03-15', '2026-05-15', '2026-07-15'])

    const yearly = expandRrule(
      day('2024-03-01'),
      'FREQ=YEARLY',
      day('2024-01-01'),
      day('2027-12-31'),
    )
    expect(yearly.map(stamp)).toEqual(['2024-03-01', '2025-03-01', '2026-03-01', '2027-03-01'])
  })
})

describe('describeRecurrence', () => {
  it('labels the notification builder rules', () => {
    expect(describeRecurrence(null)).toBeNull()
    expect(describeRecurrence('FREQ=DAILY')).toBe('EVERY DAY')
    expect(describeRecurrence('FREQ=DAILY;INTERVAL=3')).toBe('EVERY 3 DAYS')
    expect(describeRecurrence('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2')).toBe(
      'EVERY 2 WEEKS ON MON, WED',
    )
    expect(describeRecurrence('FREQ=WEEKLY;UNTIL=20261112')).toBe('EVERY WEEK · UNTIL 12-11-2026')
    expect(describeRecurrence('FREQ=DAILY;COUNT=5')).toBe('EVERY DAY · 5 TIMES')
    expect(describeRecurrence('FREQ=WEEKLY', day('2026-11-02'))).toBe('EVERY WEEK · NO END DATE')
  })

  it('returns null for an unusable rule', () => {
    expect(describeRecurrence('FREQ=HOURLY')).toBeNull()
    expect(describeRecurrence('')).toBeNull()
  })
})

describe('occurrenceDurationMs', () => {
  it('measures the first occurrence duration', () => {
    expect(
      occurrenceDurationMs(new Date('2026-11-01T09:00:00Z'), new Date('2026-11-01T17:00:00Z')),
    ).toBe(8 * 3600000)
    expect(occurrenceDurationMs(new Date('2026-11-01T09:00:00Z'), null)).toBe(0)
  })
})
