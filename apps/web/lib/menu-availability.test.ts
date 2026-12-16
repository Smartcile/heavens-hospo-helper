import { describe, expect, it } from 'vitest'
import {
  validateServingWindows,
  isMenuServedAt,
  describeMenuServing,
  describeNextMenuServing,
  menuServingViolation,
  type MenuServingWindowLike,
} from './menu-availability'

const LUNCH: MenuServingWindowLike[] = [
  { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
  { dayOfWeek: 2, fromTime: '11:30', toTime: '14:30' },
  { dayOfWeek: 3, fromTime: '11:30', toTime: '14:30' },
  { dayOfWeek: 4, fromTime: '11:30', toTime: '14:30' },
  { dayOfWeek: 5, fromTime: '11:30', toTime: '14:30' },
  { dayOfWeek: 6, fromTime: '09:00', toTime: '14:00' },
  { dayOfWeek: 0, fromTime: '09:00', toTime: '14:00' },
]

describe('validateServingWindows', () => {
  it('accepts omitted/null as an empty list', () => {
    expect(validateServingWindows(undefined)).toEqual({ ok: true, windows: [] })
    expect(validateServingWindows(null)).toEqual({ ok: true, windows: [] })
  })

  it('accepts an empty array and a valid list, sorting the rows', () => {
    expect(validateServingWindows([])).toEqual({ ok: true, windows: [] })
    const res = validateServingWindows([
      { dayOfWeek: 5, fromTime: '17:00', toTime: null },
      { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
      { dayOfWeek: 1, fromTime: '09:00', toTime: '' },
    ])
    expect(res.ok).toBe(true)
    expect(res.windows).toEqual([
      { dayOfWeek: 1, fromTime: '09:00', toTime: null },
      { dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' },
      { dayOfWeek: 5, fromTime: '17:00', toTime: null },
    ])
  })

  it('rejects a non-array payload', () => {
    const res = validateServingWindows('MON 09:00')
    expect(res.ok).toBe(false)
    expect(res.error).toBe('SERVING WINDOWS MUST BE A LIST')
  })

  it('rejects an invalid day-of-week', () => {
    expect(validateServingWindows([{ dayOfWeek: 7, fromTime: '09:00' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: -1, fromTime: '09:00' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: 1.5, fromTime: '09:00' }]).ok).toBe(false)
  })

  it('rejects invalid times', () => {
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '9:00' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '25:00' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '09:00', toTime: '14:60' }]).ok).toBe(false)
  })

  it('rejects a toTime equal to or before fromTime (no overnight wrap)', () => {
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '11:30', toTime: '11:30' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '11:30', toTime: '10:00' }]).ok).toBe(false)
    expect(validateServingWindows([{ dayOfWeek: 1, fromTime: '18:00', toTime: '00:00' }]).ok).toBe(false)
  })

  it('rejects duplicate day + fromTime rows', () => {
    const res = validateServingWindows([
      { dayOfWeek: 1, fromTime: '09:00', toTime: '10:00' },
      { dayOfWeek: 1, fromTime: '09:00', toTime: '11:00' },
    ])
    expect(res.ok).toBe(false)
    expect(res.error).toBe('DUPLICATE SERVING WINDOW')
  })

  it('normalises a blank toTime to null (end of day)', () => {
    const res = validateServingWindows([{ dayOfWeek: 0, fromTime: '09:00', toTime: '' }])
    expect(res.ok).toBe(true)
    expect(res.windows[0].toTime).toBeNull()
  })
})

describe('isMenuServedAt', () => {
  it('treats empty windows as always served', () => {
    expect(isMenuServedAt([], 1, '03:00')).toBe(true)
    expect(isMenuServedAt(undefined, 1, '03:00')).toBe(true)
  })

  it('is false on a day with no window and true inside a window', () => {
    expect(isMenuServedAt(LUNCH, 1, '12:00')).toBe(true)
    expect(isMenuServedAt(LUNCH, 0, '12:00')).toBe(true)
    expect(isMenuServedAt([{ dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' }], 2, '12:00')).toBe(false)
  })

  it('includes the fromTime and toTime boundaries', () => {
    const windows = [{ dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' }]
    expect(isMenuServedAt(windows, 1, '11:30')).toBe(true)
    expect(isMenuServedAt(windows, 1, '14:30')).toBe(true)
    expect(isMenuServedAt(windows, 1, '11:29')).toBe(false)
    expect(isMenuServedAt(windows, 1, '14:31')).toBe(false)
  })

  it('handles multiple windows per day and the gap between them', () => {
    const windows = [
      { dayOfWeek: 1, fromTime: '08:00', toTime: '11:00' },
      { dayOfWeek: 1, fromTime: '17:00', toTime: '21:00' },
    ]
    expect(isMenuServedAt(windows, 1, '09:00')).toBe(true)
    expect(isMenuServedAt(windows, 1, '15:00')).toBe(false)
    expect(isMenuServedAt(windows, 1, '18:00')).toBe(true)
  })

  it('treats a null toTime as open to 23:59', () => {
    const windows = [{ dayOfWeek: 2, fromTime: '17:00', toTime: null }]
    expect(isMenuServedAt(windows, 2, '23:59')).toBe(true)
    expect(isMenuServedAt(windows, 2, '16:59')).toBe(false)
  })
})

describe('describeMenuServing', () => {
  it('returns null when there are no windows', () => {
    expect(describeMenuServing([])).toBeNull()
    expect(describeMenuServing(undefined)).toBeNull()
  })

  it('groups consecutive days with the same windows, Monday-first', () => {
    expect(describeMenuServing(LUNCH)).toBe('MON–FRI 11:30–14:30 · SAT–SUN 09:00–14:00')
  })

  it('shows a single day and multiple windows on one day', () => {
    const windows = [
      { dayOfWeek: 3, fromTime: '17:00', toTime: '21:00' },
      { dayOfWeek: 3, fromTime: '08:00', toTime: '11:00' },
    ]
    expect(describeMenuServing(windows)).toBe('WED 08:00–11:00, 17:00–21:00')
  })

  it('shows end-of-day windows as 23:59', () => {
    expect(describeMenuServing([{ dayOfWeek: 5, fromTime: '17:00', toTime: null }])).toBe('FRI 17:00–23:59')
  })
})

describe('describeNextMenuServing', () => {
  const THURSDAY_LUNCH = [{ dayOfWeek: 4, fromTime: '11:30', toTime: '14:30' }]

  it('returns null for empty windows or none in the future', () => {
    expect(describeNextMenuServing([], 4, '09:00')).toBeNull()
    expect(describeNextMenuServing(undefined, 4, '09:00')).toBeNull()
  })

  it('finds a later opening the same day', () => {
    expect(describeNextMenuServing(THURSDAY_LUNCH, 4, '09:00')).toBe('OPENS THU 11:30')
  })

  it('wraps to the next occurrence after today has closed', () => {
    expect(describeNextMenuServing(THURSDAY_LUNCH, 4, '15:00')).toBe('OPENS THU 11:30')
  })

  it('finds the next day when today has no window', () => {
    expect(describeNextMenuServing([{ dayOfWeek: 1, fromTime: '08:00', toTime: '10:00' }], 0, '20:00')).toBe(
      'OPENS MON 08:00',
    )
  })

  it('skips a window already open/passed and finds the next window that day', () => {
    const windows = [
      { dayOfWeek: 4, fromTime: '08:00', toTime: '11:00' },
      { dayOfWeek: 4, fromTime: '17:00', toTime: '21:00' },
    ]
    expect(describeNextMenuServing(windows, 4, '12:00')).toBe('OPENS THU 17:00')
  })
})

describe('menuServingViolation', () => {
  it('returns null when the menu has no windows', () => {
    expect(menuServingViolation('LUNCH', [], 6, '15:00')).toBeNull()
    expect(menuServingViolation('LUNCH', undefined, 6, null)).toBeNull()
  })

  it('returns null when served at the given time', () => {
    expect(menuServingViolation('LUNCH', LUNCH, 1, '12:00')).toBeNull()
  })

  it('reports a timed violation with the serving summary', () => {
    const v = menuServingViolation('LUNCH', LUNCH, 1, '15:00')
    expect(v).toEqual({
      kind: 'OUTSIDE_SERVING_HOURS',
      message: 'LUNCH IS NOT SERVED AT 15:00 (MON–FRI 11:30–14:30 · SAT–SUN 09:00–14:00)',
    })
  })

  it('date-only check passes when the day has any window and fails otherwise', () => {
    expect(menuServingViolation('LUNCH', LUNCH, 1, null)).toBeNull()
    expect(menuServingViolation('LUNCH', LUNCH, 1, '')).toBeNull()
    expect(menuServingViolation('LUNCH', LUNCH, 6, null)).toBeNull()
    expect(menuServingViolation('LUNCH', LUNCH, 2, null)).toBeNull()
    const onlyMon = [{ dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' }]
    expect(menuServingViolation('LUNCH', onlyMon, 6, null)).toEqual({
      kind: 'OUTSIDE_SERVING_HOURS',
      message: 'LUNCH IS NOT SERVED ON SATURDAY',
    })
  })

  it('falls back to the date-only check for an unparseable time', () => {
    const onlyMon = [{ dayOfWeek: 1, fromTime: '11:30', toTime: '14:30' }]
    expect(menuServingViolation('LUNCH', onlyMon, 1, 'noon')).toBeNull()
    expect(menuServingViolation('LUNCH', onlyMon, 6, 'noon')?.message).toBe(
      'LUNCH IS NOT SERVED ON SATURDAY',
    )
  })

  it('returns null for an invalid day-of-week', () => {
    expect(menuServingViolation('LUNCH', LUNCH, 9, '12:00')).toBeNull()
  })
})
