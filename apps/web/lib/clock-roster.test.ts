import { describe, expect, it } from 'vitest'
import {
  classifyClockRoster,
  type ClassifyClockRosterInput,
  type RosterShiftInput,
} from './clock-roster'
import { zonedTimeToUtc } from '@/lib/weather'

const NZ = 'Pacific/Auckland'

function nz(time: string, date = '2026-12-16', timezone = NZ): string {
  return zonedTimeToUtc(date, time, timezone).toISOString()
}

function shift(over: Partial<RosterShiftInput> = {}): RosterShiftInput {
  return {
    venueId: 'v1',
    venueName: 'Eatery',
    venueTimezone: NZ,
    date: '2026-12-16',
    startTime: '09:00',
    endTime: '17:00',
    status: 'PUBLISHED',
    positionName: 'BARISTA',
    ...over,
  }
}

function classify(over: Partial<ClassifyClockRosterInput> = {}): ReturnType<typeof classifyClockRoster> {
  return classifyClockRoster({
    clockVenueId: 'v1',
    clockVenueTimezone: NZ,
    clockIn: nz('09:00'),
    clockOut: nz('17:00'),
    staffWorkProfile: 'OPERATIONAL',
    linkedVenueIds: ['v2'],
    shifts: [shift()],
    ...over,
  })
}

describe('classifyClockRoster', () => {
  it('returns OK with the scheduled shift details for a matching published shift', () => {
    expect(classify()).toEqual({
      status: 'OK',
      scheduled: [
        {
          venueId: 'v1',
          venueName: 'Eatery',
          date: '2026-12-16',
          startTime: '09:00',
          endTime: '17:00',
          positionName: 'BARISTA',
        },
      ],
    })
  })

  it('applies a ±30-minute grace window at both ends of the shift', () => {
    expect(classify({ clockIn: nz('08:30'), clockOut: nz('17:00') })?.status).toBe('OK')
    expect(classify({ clockIn: nz('09:00'), clockOut: nz('17:30') })?.status).toBe('OK')
    expect(classify({ clockIn: nz('08:30'), clockOut: nz('17:30') })?.status).toBe('OK')
    expect(classify({ clockIn: nz('08:29'), clockOut: nz('17:00') })?.status).toBe(
      'OUTSIDE_ROSTERED_HOURS',
    )
    expect(classify({ clockIn: nz('09:00'), clockOut: nz('17:31') })?.status).toBe(
      'OUTSIDE_ROSTERED_HOURS',
    )
  })

  it('treats a session with no overlap as OUTSIDE_ROSTERED_HOURS even when close to the shift', () => {
    const result = classify({ clockIn: nz('08:00'), clockOut: nz('08:30') })
    expect(result?.status).toBe('OUTSIDE_ROSTERED_HOURS')
    expect(result?.scheduled).toHaveLength(1)
  })

  it('warns NOT_ROSTERED when there are no published shifts that day', () => {
    expect(classify({ shifts: [] })).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
  })

  it('warns SCHEDULED_AT_OTHER_VENUE and shows the linked venue shift', () => {
    const result = classify({
      shifts: [
        shift({
          venueId: 'v2',
          venueName: 'Events',
          positionName: 'BARTENDER',
          startTime: '10:00',
          endTime: '18:00',
        }),
      ],
    })
    expect(result).toEqual({
      status: 'SCHEDULED_AT_OTHER_VENUE',
      scheduled: [
        {
          venueId: 'v2',
          venueName: 'Events',
          date: '2026-12-16',
          startTime: '10:00',
          endTime: '18:00',
          positionName: 'BARTENDER',
        },
      ],
    })
  })

  it('ignores shifts at unlinked venues', () => {
    const result = classify({
      linkedVenueIds: [],
      shifts: [
        shift({ venueId: 'v2', venueName: 'Rooms', startTime: '10:00', endTime: '18:00' }),
      ],
    })
    expect(result).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
  })

  it('prefers the on-venue OUTSIDE_ROSTERED_HOURS warning when a linked-venue shift also exists', () => {
    const result = classify({
      clockIn: nz('06:00'),
      clockOut: nz('07:00'),
      shifts: [
        shift(),
        shift({ venueId: 'v2', venueName: 'Events', startTime: '06:00', endTime: '14:00' }),
      ],
    })
    expect(result?.status).toBe('OUTSIDE_ROSTERED_HOURS')
    expect(result?.scheduled.map((s) => s.venueId)).toEqual(['v1'])
  })

  it('handles an overnight shift (end rolls into the next local day)', () => {
    const result = classify({
      clockIn: nz('22:00'),
      clockOut: nz('05:00', '2026-12-17'),
      shifts: [shift({ startTime: '22:00', endTime: '06:00', positionName: null })],
    })
    expect(result?.status).toBe('OK')
    expect(result?.scheduled).toEqual([
      {
        venueId: 'v1',
        venueName: 'Eatery',
        date: '2026-12-16',
        startTime: '22:00',
        endTime: '06:00',
        positionName: null,
      },
    ])
  })

  it('matches an overnight shift dated the previous day after midnight (#564)', () => {
    const result = classify({
      clockIn: nz('00:30', '2026-12-17'),
      clockOut: nz('06:00', '2026-12-17'),
      shifts: [shift({ startTime: '22:00', endTime: '06:00' })],
    })
    expect(result?.status).toBe('OK')
    expect(result?.scheduled).toEqual([
      {
        venueId: 'v1',
        venueName: 'Eatery',
        date: '2026-12-16',
        startTime: '22:00',
        endTime: '06:00',
        positionName: 'BARISTA',
      },
    ])
  })

  it('flags an after-midnight session that runs past the previous-day overnight shift', () => {
    const result = classify({
      clockIn: nz('00:30', '2026-12-17'),
      clockOut: nz('07:00', '2026-12-17'),
      shifts: [shift({ startTime: '22:00', endTime: '06:00' })],
    })
    expect(result?.status).toBe('OUTSIDE_ROSTERED_HOURS')
  })

  it('ignores previous-day shifts that do not cross midnight or overlap the session', () => {
    expect(
      classify({
        clockIn: nz('00:30', '2026-12-17'),
        clockOut: nz('02:00', '2026-12-17'),
        shifts: [shift({ startTime: '09:00', endTime: '17:00' })],
      }),
    ).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
    expect(
      classify({
        clockIn: nz('00:30', '2026-12-17'),
        clockOut: nz('02:00', '2026-12-17'),
        shifts: [shift({ startTime: '22:00', endTime: '00:15' })],
      }),
    ).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
  })

  it('handles multiple shifts, ordering by start time and capping the detail list', () => {
    const result = classify({
      clockIn: nz('12:00'),
      clockOut: nz('18:00'),
      maxScheduled: 2,
      shifts: [
        shift({ startTime: '12:00', endTime: '18:00', positionName: 'FLOOR' }),
        shift({ startTime: '07:00', endTime: '11:00', positionName: 'BREAKFAST' }),
        shift({ startTime: '19:00', endTime: '23:00', positionName: 'DINNER' }),
      ],
    })
    expect(result?.status).toBe('OK')
    expect(result?.scheduled.map((s) => s.startTime)).toEqual(['07:00', '12:00'])
  })

  it('compares the session using the venue-local calendar day across timezones', () => {
    // 09:00 NZDT on 16 Dec is 20:00 UTC on 15 Dec.
    expect(nz('09:00')).toBe('2026-12-15T20:00:00.000Z')
    expect(classify({ clockIn: '2026-12-15T20:00:00.000Z', clockOut: '2026-12-16T04:00:00.000Z' })?.status).toBe('OK')
    // A shift dated the UTC day (15 Dec) is not the session's venue-local day.
    expect(
      classify({ shifts: [shift({ date: '2026-12-15' })] })?.status,
    ).toBe('NOT_ROSTERED')
  })

  it('ignores DRAFT and deleted shifts', () => {
    expect(classify({ shifts: [shift({ status: 'DRAFT' })] })).toEqual({
      status: 'NOT_ROSTERED',
      scheduled: [],
    })
    expect(classify({ shifts: [shift({ deletedAt: new Date() })] })).toEqual({
      status: 'NOT_ROSTERED',
      scheduled: [],
    })
  })

  it('suppresses ADMIN_ONLY and soft-deleted staff', () => {
    expect(classify({ staffWorkProfile: 'ADMIN_ONLY' })).toBeNull()
    expect(classify({ staffWorkProfile: 'ADMIN_ONLY', shifts: [] })).toBeNull()
    expect(classify({ staffDeletedAt: new Date() })).toBeNull()
  })

  it('uses each shift venue timezone to build instants', () => {
    // Shift at the clock venue stored with UTC times; clockIn 09:00 UTC matches.
    const result = classify({
      clockVenueTimezone: 'UTC',
      clockIn: '2026-12-16T09:00:00.000Z',
      clockOut: '2026-12-16T17:00:00.000Z',
      shifts: [shift({ venueTimezone: 'UTC' })],
    })
    expect(result?.status).toBe('OK')
  })

  it('falls back to defaultTimezone when venue timezones are absent', () => {
    const result = classify({
      clockVenueTimezone: null,
      defaultTimezone: 'UTC',
      clockIn: '2026-12-16T09:00:00.000Z',
      clockOut: '2026-12-16T17:00:00.000Z',
      shifts: [shift({ venueTimezone: null })],
    })
    expect(result?.status).toBe('OK')
  })
})
