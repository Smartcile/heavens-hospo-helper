import { describe, expect, it } from 'vitest'
import {
  describeParkingWindow,
  normaliseParkingWindow,
  parkingDateKey,
  parkingTypeAvailableOn,
  parkingTypeWindowState,
} from './parking-window'

function type(from: string | null, until: string | null) {
  return {
    availableFrom: from ? new Date(`${from}T00:00:00.000Z`) : null,
    availableUntil: until ? new Date(`${until}T00:00:00.000Z`) : null,
  }
}

describe('normaliseParkingWindow', () => {
  it('treats blanks as unbounded', () => {
    expect(normaliseParkingWindow(null, undefined)).toEqual({ ok: true, from: null, until: null })
    expect(normaliseParkingWindow('', '')).toEqual({ ok: true, from: null, until: null })
  })

  it('accepts a single day and a range', () => {
    expect(normaliseParkingWindow('2026-11-29', '2026-11-29')).toEqual({
      ok: true,
      from: '2026-11-29',
      until: '2026-11-29',
    })
  })

  it('rejects malformed dates', () => {
    expect(normaliseParkingWindow('29/11/2026', null)).toEqual({
      ok: false,
      error: 'START DATE MUST BE YYYY-MM-DD',
    })
    expect(normaliseParkingWindow(null, 'tomorrow')).toEqual({
      ok: false,
      error: 'END DATE MUST BE YYYY-MM-DD',
    })
  })

  it('rejects an end before the start', () => {
    expect(normaliseParkingWindow('2026-11-30', '2026-11-29')).toEqual({
      ok: false,
      error: 'THE END DATE MUST BE ON OR AFTER THE START DATE',
    })
  })
})

describe('parkingDateKey', () => {
  it('reads a stored @db.Date as its UTC calendar date', () => {
    expect(parkingDateKey(new Date('2026-11-29T00:00:00.000Z'))).toBe('2026-11-29')
  })

  it('accepts a day key and an ISO string', () => {
    expect(parkingDateKey('2026-11-29')).toBe('2026-11-29')
    expect(parkingDateKey('2026-11-29T00:00:00.000Z')).toBe('2026-11-29')
    expect(parkingDateKey(null)).toBeNull()
  })
})

describe('parkingTypeAvailableOn', () => {
  it('is available every day when no window is set', () => {
    const always = type(null, null)
    expect(parkingTypeAvailableOn(always, '2026-01-01')).toBe(true)
    expect(parkingTypeWindowState(always, '2026-11-29')).toBe('ALWAYS')
  })

  it('is available on a single inclusive day only', () => {
    const event = type('2026-11-29', '2026-11-29')
    expect(parkingTypeAvailableOn(event, '2026-11-28')).toBe(false)
    expect(parkingTypeAvailableOn(event, '2026-11-29')).toBe(true)
    expect(parkingTypeAvailableOn(event, '2026-11-30')).toBe(false)
    expect(parkingTypeWindowState(event, '2026-11-28')).toBe('UPCOMING')
    expect(parkingTypeWindowState(event, '2026-11-29')).toBe('OPEN')
    expect(parkingTypeWindowState(event, '2026-11-30')).toBe('ENDED')
  })

  it('includes both ends of a range', () => {
    const range = type('2026-11-28', '2026-11-30')
    expect(parkingTypeAvailableOn(range, '2026-11-28')).toBe(true)
    expect(parkingTypeAvailableOn(range, '2026-11-29')).toBe(true)
    expect(parkingTypeAvailableOn(range, '2026-11-30')).toBe(true)
  })

  it('treats a from-only window as open from that day onwards', () => {
    const fromOnly = type('2026-11-29', null)
    expect(parkingTypeAvailableOn(fromOnly, '2026-11-28')).toBe(false)
    expect(parkingTypeAvailableOn(fromOnly, '2027-01-01')).toBe(true)
    expect(parkingTypeWindowState(fromOnly, '2027-01-01')).toBe('OPEN')
  })
})

describe('describeParkingWindow', () => {
  it('labels always, upcoming, open and ended day-first', () => {
    expect(describeParkingWindow(type(null, null), '2026-11-29')).toBe('ALWAYS')
    expect(describeParkingWindow(type('2026-11-30', null), '2026-11-29')).toBe(
      'FROM 30-11-2026',
    )
    expect(describeParkingWindow(type('2026-11-29', '2026-11-29'), '2026-11-29')).toBe(
      'OPEN TODAY · UNTIL 29-11-2026',
    )
    expect(describeParkingWindow(type('2026-11-28', '2026-11-29'), '2026-11-29')).toBe(
      'OPEN TODAY · UNTIL 29-11-2026',
    )
    expect(describeParkingWindow(type(null, '2026-11-27'), '2026-11-29')).toBe(
      'ENDED 27-11-2026',
    )
  })
})
