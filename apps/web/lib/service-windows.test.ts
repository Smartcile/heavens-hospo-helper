import { describe, expect, it } from 'vitest'
import {
  bookingFitsWindows,
  bookableSlotsForService,
  describeServiceWindows,
  firstOpenTime,
  lastCloseTime,
  openElapsedFraction,
  openElapsedMinutes,
  openWindowMinutes,
  serviceWindowsForDate,
  type ServiceWindow,
  type ServiceWindowInput,
} from './service-windows'

const friday = (start: string, end: string): ServiceWindowInput => ({
  name: 'FRIDAY MENU',
  slots: [{ dayOfWeek: 5, startTime: start, endTime: end }],
  exceptions: [],
})

const sunday = (start: string, end: string): ServiceWindowInput => ({
  name: 'SUNDAY ROAST',
  slots: [{ dayOfWeek: 0, startTime: start, endTime: end }],
  exceptions: [],
})

describe('serviceWindowsForDate', () => {
  it('returns the weekly slot for the matching weekday', () => {
    // 2026-08-14 is a Friday
    expect(serviceWindowsForDate([friday('17:00', '21:00')], '2026-08-14')).toEqual([
      { startMins: 1020, endMins: 1260, names: ['FRIDAY MENU'] },
    ])
  })

  it('returns nothing on a weekday with no slot', () => {
    // 2026-08-10 is a Monday
    expect(serviceWindowsForDate([friday('17:00', '21:00')], '2026-08-10')).toEqual([])
  })

  it('drops the day when a date exception closes it', () => {
    const svc: ServiceWindowInput = {
      ...friday('17:00', '21:00'),
      exceptions: [{ date: '2026-08-14', closed: true, startTime: null, endTime: null }],
    }
    expect(serviceWindowsForDate([svc], '2026-08-14')).toEqual([])
  })

  it('overrides the weekly rule with an exception time', () => {
    const svc: ServiceWindowInput = {
      ...friday('17:00', '21:00'),
      exceptions: [{ date: '2026-08-14', closed: false, startTime: '18:30', endTime: '23:00' }],
    }
    expect(serviceWindowsForDate([svc], '2026-08-14')).toEqual([
      { startMins: 1110, endMins: 1380, names: ['FRIDAY MENU'] },
    ])
  })

  it('merges overlapping windows and unions the labels', () => {
    const svcA = friday('17:00', '21:00')
    const svcB: ServiceWindowInput = {
      name: 'LIVE MUSIC',
      slots: [{ dayOfWeek: 5, startTime: '19:00', endTime: '23:00' }],
      exceptions: [],
    }
    expect(serviceWindowsForDate([svcA, svcB], '2026-08-14')).toEqual([
      { startMins: 1020, endMins: 1380, names: ['FRIDAY MENU', 'LIVE MUSIC'] },
    ])
  })

  it('merges adjacent windows into one contiguous band', () => {
    const svcA = friday('17:00', '19:00')
    const svcB: ServiceWindowInput = {
      name: 'LATE BAR',
      slots: [{ dayOfWeek: 5, startTime: '19:00', endTime: '22:00' }],
      exceptions: [],
    }
    expect(serviceWindowsForDate([svcA, svcB], '2026-08-14')).toEqual([
      { startMins: 1020, endMins: 1320, names: ['FRIDAY MENU', 'LATE BAR'] },
    ])
  })

  it('keeps non-overlapping windows separate', () => {
    const svcA = friday('12:00', '14:00')
    const svcB = friday('18:00', '21:00')
    expect(serviceWindowsForDate([svcA, svcB], '2026-08-14')).toEqual([
      { startMins: 720, endMins: 840, names: ['FRIDAY MENU'] },
      { startMins: 1080, endMins: 1260, names: ['FRIDAY MENU'] },
    ])
  })

  it('handles a service with no name (server-side shapes)', () => {
    const svc: ServiceWindowInput = {
      slots: [{ dayOfWeek: 5, startTime: '17:00', endTime: '21:00' }],
      exceptions: [],
    }
    expect(serviceWindowsForDate([svc], '2026-08-14')).toEqual([
      { startMins: 1020, endMins: 1260, names: [] },
    ])
  })
})

describe('bookingFitsWindows', () => {
  const windows = serviceWindowsForDate([friday('17:00', '21:00')], '2026-08-14')

  it('accepts a booking wholly inside a window', () => {
    expect(bookingFitsWindows(windows, 1080, 1260)).toBe(true) // 18:00–21:00
  })

  it('rejects a booking that starts outside the window', () => {
    expect(bookingFitsWindows(windows, 1000, 1080)).toBe(false) // 16:40–18:00
  })

  it('rejects a booking that ends outside the window', () => {
    expect(bookingFitsWindows(windows, 1080, 1320)).toBe(false) // 18:00–22:00
  })

  it('rejects a booking spanning two windows', () => {
    const two = serviceWindowsForDate([friday('12:00', '14:00'), friday('18:00', '21:00')], '2026-08-14')
    expect(bookingFitsWindows(two, 840, 1080)).toBe(false) // 14:00–18:00 sits between
  })

  it('rejects everything when there are no windows', () => {
    expect(bookingFitsWindows([], 1080, 1260)).toBe(false)
  })
})

describe('bookableSlotsForService', () => {
  it('defaults to 15-minute starts across the window', () => {
    const slots = bookableSlotsForService(friday('17:00', '21:00'), '2026-08-14')
    expect(slots).toHaveLength(16)
    expect(slots[0]).toEqual({ startMins: 1020, endMins: 1260 })
    expect(slots[15]).toEqual({ startMins: 1245, endMins: 1260 }) // 20:45, clamped to window end
  })

  it('steps by the configured interval', () => {
    const svc: ServiceWindowInput = { ...friday('17:00', '21:00'), bookingIntervalMinutes: 30 }
    expect(bookableSlotsForService(svc, '2026-08-14').map((s) => s.startMins)).toEqual([1020, 1050, 1080, 1110, 1140, 1170, 1200, 1230])
  })

  it('steps hourly when the interval is 60', () => {
    const svc: ServiceWindowInput = { ...friday('17:00', '21:00'), bookingIntervalMinutes: 60 }
    expect(bookableSlotsForService(svc, '2026-08-14').map((s) => s.startMins)).toEqual([1020, 1080, 1140, 1200])
  })

  it('uses exactly the bookable times when set, ignoring the interval', () => {
    const svc: ServiceWindowInput = {
      ...friday('17:00', '21:00'),
      bookingIntervalMinutes: 15,
      bookableTimes: ['17:00', '18:00'],
    }
    expect(bookableSlotsForService(svc, '2026-08-14').map((s) => s.startMins)).toEqual([1020, 1080])
  })

  it('drops bookable times outside the window', () => {
    const svc: ServiceWindowInput = {
      ...friday('17:00', '21:00'),
      bookableTimes: ['17:00', '12:00', '22:00'],
    }
    expect(bookableSlotsForService(svc, '2026-08-14').map((s) => s.startMins)).toEqual([1020])
  })

  it('returns nothing when the service does not run that date', () => {
    expect(bookableSlotsForService(friday('17:00', '21:00'), '2026-08-10')).toEqual([])
  })

  it('falls back to 15 when the interval is missing or invalid', () => {
    const svc: ServiceWindowInput = { ...friday('17:00', '21:00'), bookingIntervalMinutes: 0 }
    expect(bookableSlotsForService(svc, '2026-08-14')).toHaveLength(16)
    expect(bookableSlotsForService(friday('17:00', '21:00'), '2026-08-14')).toHaveLength(16)
  })
})

describe('open-hours pacing helpers (#495)', () => {
  const at = (start: string, end: string, names: string[] = []): ServiceWindow => {
    const mins = (t: string) => {
      const [h, m] = t.split(':').map(Number)
      return h * 60 + m
    }
    return { startMins: mins(start), endMins: mins(end), names }
  }
  const lunchDinner = [at('11:30', '14:30'), at('17:00', '21:00')]

  it('sums open minutes across merged windows', () => {
    expect(openWindowMinutes(lunchDinner)).toBe(180 + 240)
    expect(openWindowMinutes([])).toBe(0)
    expect(openWindowMinutes([at('09:00', '09:00')])).toBe(0)
  })

  it('is 0 before first open, counts inside a window, freezes between services and reaches 1 after close', () => {
    expect(openElapsedFraction(lunchDinner, 600)).toBe(0) // 10:00
    expect(openElapsedFraction(lunchDinner, 690)).toBe(0) // 11:30 exact open
    expect(openElapsedFraction(lunchDinner, 750)).toBeCloseTo(60 / 420, 10) // 12:30
    expect(openElapsedFraction(lunchDinner, 870)).toBeCloseTo(180 / 420, 10) // 14:30 close
    expect(openElapsedFraction(lunchDinner, 960)).toBeCloseTo(180 / 420, 10) // 16:00 gap frozen
    expect(openElapsedFraction(lunchDinner, 1020)).toBeCloseTo(180 / 420, 10) // 17:00 reopen
    expect(openElapsedFraction(lunchDinner, 1140)).toBeCloseTo(300 / 420, 10) // 19:00
    expect(openElapsedFraction(lunchDinner, 1260)).toBe(1) // 21:00 close
    expect(openElapsedFraction(lunchDinner, 1439)).toBe(1) // after close
  })

  it('returns 0 for empty windows (closed day) and clamps bad input', () => {
    expect(openElapsedFraction([], 700)).toBe(0)
    expect(openElapsedFraction(lunchDinner, Number.NaN)).toBe(0)
    expect(openElapsedFraction(lunchDinner, -100)).toBe(0)
    expect(openElapsedFraction(lunchDinner, 9999)).toBe(1)
    expect(openElapsedMinutes(lunchDinner, 750)).toBe(60)
    expect(openElapsedMinutes(lunchDinner, 960)).toBe(180)
    expect(openElapsedMinutes(lunchDinner, Number.NaN)).toBe(0)
    expect(openElapsedMinutes(lunchDinner, 2000)).toBe(420)
  })

  it('handles unmerged windows independently', () => {
    const separate = [at('18:00', '21:00'), at('11:30', '14:30')]
    expect(openWindowMinutes(separate)).toBe(360)
    expect(openElapsedFraction(separate, 780)).toBeCloseTo(90 / 360, 10)
    expect(openElapsedFraction(separate, 1200)).toBeCloseTo(300 / 360, 10)
  })

  it('reports first open and last close times plus a plain caption', () => {
    expect(firstOpenTime(lunchDinner)).toBe('11:30')
    expect(lastCloseTime(lunchDinner)).toBe('21:00')
    expect(firstOpenTime([])).toBeNull()
    expect(lastCloseTime([])).toBeNull()
    expect(describeServiceWindows(lunchDinner)).toBe('11:30–14:30, 17:00–21:00')
    expect(describeServiceWindows([at('17:00', '21:00')])).toBe('17:00–21:00')
    expect(describeServiceWindows([])).toBe('')
    // Ordering is by start regardless of input order.
    expect(describeServiceWindows([at('17:00', '21:00'), at('11:30', '14:30')])).toBe(
      '11:30–14:30, 17:00–21:00',
    )
  })
})
