import { describe, expect, it } from 'vitest'
import {
  blockersCoveredBySnapshot,
  calendarEventRange,
  formatWallClock,
  isBookingOccupying,
  isEventOccupying,
  occupancyOverrideLabel,
  rangesOverlap,
  timeToMinutes,
  validateOccupancyOverride,
  wallClockDateKey,
  wallClockRange,
} from './room-occupancy'

describe('wallClockRange', () => {
  it('builds a venue wall-clock window from date + "HH:mm"', () => {
    const range = wallClockRange('2026-12-12', '18:00', '20:00')
    expect(range.startKey).toBe('2026-12-12 18:00')
    expect(range.endKey).toBe('2026-12-12 20:00')
    expect(range.endMs - range.startMs).toBe(2 * 60 * 60 * 1000)
  })

  it('treats a null start as 00:00 and a null end as the end of the day', () => {
    const range = wallClockRange('2026-12-12', null, null)
    expect(range.startKey).toBe('2026-12-12 00:00')
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('rolls an end at/before the start to the next day', () => {
    const overnight = wallClockRange('2026-12-12', '22:00', '02:00')
    expect(overnight.startKey).toBe('2026-12-12 22:00')
    expect(overnight.endKey).toBe('2026-12-13 02:00')

    const same = wallClockRange('2026-12-12', '18:00', '18:00')
    expect(same.endKey).toBe('2026-12-13 18:00')
  })

  it('accepts 24:00 as an end and H:mm as a start', () => {
    const range = wallClockRange('2026-12-12', '6:00', '24:00')
    expect(range.startKey).toBe('2026-12-12 06:00')
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('accepts an optional seconds part without degrading the window', () => {
    const range = wallClockRange('2026-12-12', '18:00:00', '20:30:59')
    expect(range.startKey).toBe('2026-12-12 18:00')
    expect(range.endKey).toBe('2026-12-12 20:30')
  })
})

describe('calendarEventRange', () => {
  it('normalises an ICS all-day event from date parts (exclusive DTEND)', () => {
    const range = calendarEventRange({
      startsAt: new Date('2026-12-12T00:00:00Z'),
      endsAt: new Date('2026-12-13T00:00:00Z'),
      allDay: true,
    })
    expect(range.startKey).toBe('2026-12-12 00:00')
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('handles an iVvy 00:00–23:59 blockout as the whole day', () => {
    const range = calendarEventRange({
      startsAt: new Date('2026-12-12T00:00:00Z'),
      endsAt: new Date('2026-12-12T23:59:00Z'),
      allDay: true,
    })
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('covers the start day when an all-day row has no end', () => {
    const range = calendarEventRange({
      startsAt: new Date('2026-12-12T00:00:00Z'),
      endsAt: null,
      allDay: true,
    })
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('covers the rest of the start day for a timed row with no end', () => {
    const range = calendarEventRange({
      startsAt: new Date('2026-12-12T18:00:00Z'),
      endsAt: null,
      allDay: false,
    })
    expect(range.startKey).toBe('2026-12-12 18:00')
    expect(range.endKey).toBe('2026-12-13 00:00')
  })

  it('overlaps each day of a multi-day all-day row and stops at its exclusive end', () => {
    const range = calendarEventRange({
      startsAt: new Date('2026-12-11T00:00:00Z'),
      endsAt: new Date('2026-12-14T00:00:00Z'),
      allDay: true,
    })
    expect(range.startKey).toBe('2026-12-11 00:00')
    expect(range.endKey).toBe('2026-12-14 00:00')

    // Middle day, evening: inside the multi-day block.
    expect(rangesOverlap(range, wallClockRange('2026-12-12', '18:00', '20:00'))).toBe(true)
    // Last covered day: still inside until midnight.
    expect(rangesOverlap(range, wallClockRange('2026-12-13', '23:00', '23:59'))).toBe(true)
    // Exclusive end: the 14th is no longer covered.
    expect(rangesOverlap(range, wallClockRange('2026-12-14', '00:00', '02:00'))).toBe(false)
  })
})

describe('rangesOverlap', () => {
  it('is half-open: touching windows do not conflict', () => {
    const first = wallClockRange('2026-12-12', '18:00', '20:00')
    const next = wallClockRange('2026-12-12', '20:00', '22:00')
    expect(rangesOverlap(first, next)).toBe(false)
    expect(rangesOverlap(first, wallClockRange('2026-12-12', '19:59', '21:00'))).toBe(true)
  })
})

describe('status rules', () => {
  it('every booking status blocks except CANCELLED and NO_SHOW (COMPLETED blocks)', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED']) {
      expect(isBookingOccupying(status)).toBe(true)
    }
    expect(isBookingOccupying('CANCELLED')).toBe(false)
    expect(isBookingOccupying('NO_SHOW')).toBe(false)
  })

  it('only CONFIRMED and IN_PROGRESS BEO events block', () => {
    expect(isEventOccupying('CONFIRMED')).toBe(true)
    expect(isEventOccupying('IN_PROGRESS')).toBe(true)
    for (const status of ['ENQUIRY', 'DRAFT', 'TENTATIVE', 'COMPLETED', 'CANCELLED']) {
      expect(isEventOccupying(status)).toBe(false)
    }
  })
})

describe('validateOccupancyOverride', () => {
  it('never lets a viewer without the override key override, even with a reason', () => {
    expect(validateOccupancyOverride(false, 'A sufficiently long reason')).toEqual({
      ok: false,
      code: 'ADMIN_ONLY',
    })
    expect(validateOccupancyOverride(false, 'A sufficiently long reason')).toEqual({
      ok: false,
      code: 'ADMIN_ONLY',
    })
  })

  it('requires a permitted reason of 10–500 trimmed characters', () => {
    expect(validateOccupancyOverride(true, '')).toEqual({ ok: false, code: 'REASON_REQUIRED' })
    expect(validateOccupancyOverride(true, 'TOO SHORT')).toEqual({
      ok: false,
      code: 'REASON_REQUIRED',
    })
    expect(validateOccupancyOverride(true, 'x'.repeat(501))).toEqual({
      ok: false,
      code: 'REASON_TOO_LONG',
    })
    expect(validateOccupancyOverride(true, '  A valid reason  ')).toEqual({
      ok: true,
      reason: 'A valid reason',
    })
  })
})

describe('blockersCoveredBySnapshot', () => {
  const CURRENT = [
    { source: 'IVVY', id: 'ce1' },
    { source: 'BOOKING', id: 'b1' },
  ]

  it('passes only when every current blocker is in the stamped snapshot', () => {
    expect(blockersCoveredBySnapshot(CURRENT, CURRENT)).toBe(true)
    // Extra historical entries are harmless.
    expect(
      blockersCoveredBySnapshot(CURRENT, [
        ...CURRENT,
        { source: 'EVENT', id: 'e-old', roomName: 'ROOM A' },
      ]),
    ).toBe(true)
    // A blocker the override never saw needs a fresh override.
    expect(
      blockersCoveredBySnapshot(CURRENT, [{ source: 'IVVY', id: 'ce1' }]),
    ).toBe(false)
    expect(
      blockersCoveredBySnapshot(CURRENT, [
        { source: 'IVVY', id: 'ce1' },
        { source: 'BOOKING', id: 'b-other' },
      ]),
    ).toBe(false)
  })

  it('fails closed on a missing, malformed or empty snapshot', () => {
    expect(blockersCoveredBySnapshot(CURRENT, null)).toBe(false)
    expect(blockersCoveredBySnapshot(CURRENT, [])).toBe(false)
    expect(blockersCoveredBySnapshot(CURRENT, ['ce1', { source: 'IVVY' }])).toBe(false)
    expect(blockersCoveredBySnapshot([], null)).toBe(true)
  })
})

describe('formatting helpers', () => {
  it('formats and parses venue wall clock without a timezone shift', () => {
    expect(timeToMinutes('18:00')).toBe(1080)
    expect(timeToMinutes('6:00')).toBe(360)
    expect(timeToMinutes('24:00')).toBe(1440)
    expect(timeToMinutes('18:00:00')).toBe(1080)
    expect(timeToMinutes('18:30:45')).toBe(1110)
    expect(timeToMinutes('24:00:00')).toBe(1440)
    expect(timeToMinutes('18:00:60')).toBeNull()
    expect(timeToMinutes('18:60')).toBeNull()
    expect(timeToMinutes('24:00:01')).toBeNull()
    expect(wallClockDateKey(Date.UTC(2026, 11, 12, 18, 0))).toBe('2026-12-12')
    expect(formatWallClock(Date.UTC(2026, 11, 12, 18, 0))).toBe('2026-12-12 18:00')
  })

  it('renders the override stamp line day-first from the local instant', () => {
    expect(occupancyOverrideLabel(null, null, null)).toBeNull()
    // Local noon on the 12th — TZ-independent.
    expect(
      occupancyOverrideLabel(
        new Date(2026, 11, 12, 12, 0),
        'ADMIN ONE',
        'WEDDING ALREADY IN THE ROOM',
      ),
    ).toBe('ROOM OVERRIDE — 12-12-2026 BY ADMIN ONE · WEDDING ALREADY IN THE ROOM')
    expect(occupancyOverrideLabel(new Date(2026, 11, 12, 12, 0), null, null)).toBe(
      'ROOM OVERRIDE — 12-12-2026',
    )
    expect(occupancyOverrideLabel('not-a-date', null, null)).toBeNull()
  })
})
