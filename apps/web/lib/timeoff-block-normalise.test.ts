import { describe, it, expect } from 'vitest'
import {
  planTimeOffBlockNormalisation,
  timeOffNeedsBlocking,
  timeOffNormaliseComment,
  type TimeOffBlockRow,
} from '../../../packages/db/prisma/timeoff-block-normalise'

const day = (key: string) => new Date(`${key}T00:00:00Z`)

function row(over: Partial<TimeOffBlockRow> = {}): TimeOffBlockRow {
  return {
    id: 'a1',
    venueId: 'v1',
    staffId: 'st1',
    date: day('2026-11-12'),
    seriesId: null,
    type: 'AVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: true,
    status: 'APPROVED',
    ...over,
  }
}

describe('planTimeOffBlockNormalisation (#266)', () => {
  it('normalises fully available APPROVED and PENDING time-off days', () => {
    const actions = planTimeOffBlockNormalisation([
      row({ id: 'approved', status: 'APPROVED' }),
      row({ id: 'pending', status: 'PENDING' }),
    ], '2026-12-08')

    expect(actions.map((a) => a.row.id)).toEqual(['approved', 'pending'])
    expect(actions.map((a) => a.row.status)).toEqual(['APPROVED', 'PENDING'])
  })

  it('normalises a windowed day whose AVAILABLE windows cover the whole day', () => {
    const actions = planTimeOffBlockNormalisation([
      row({
        id: 'windowed',
        isAllDay: false,
        segments: [
          { type: 'AVAILABLE', startTime: '00:00', endTime: '12:00' },
          { type: 'AVAILABLE', startTime: '12:00', endTime: '24:00' },
        ],
      }),
    ], '2026-12-08')

    expect(actions.map((a) => a.row.id)).toEqual(['windowed'])
  })

  it('skips DECLINED rows — the declined proposal is evidence of what was refused', () => {
    expect(planTimeOffBlockNormalisation([row({ status: 'DECLINED' })], '2026-12-08')).toEqual([])
    expect(timeOffNeedsBlocking(row({ status: 'DECLINED' }))).toBe(false)
  })

  it('skips rows without the time-off flag', () => {
    expect(planTimeOffBlockNormalisation([row({ timeOff: false })], '2026-12-08')).toEqual([])
  })

  it('does not write when the day already blocks time', () => {
    const blocked = [
      row({ id: 'all-day-off', type: 'UNAVAILABLE' }),
      row({
        id: 'half-day',
        isAllDay: false,
        type: 'UNAVAILABLE',
        segments: [
          { type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' },
          { type: 'AVAILABLE', startTime: '12:00', endTime: '24:00' },
        ],
      }),
    ]

    expect(planTimeOffBlockNormalisation(blocked, '2026-12-08')).toEqual([])
  })

  it('carries one SYSTEM audit comment per changed day, including the run date', () => {
    expect(timeOffNormaliseComment('2026-12-08'))
      .toBe('NORMALISED: TIME OFF DAY WAS FULLY AVAILABLE — MARKED UNAVAILABLE (2026-12-08)')
  })

  it('is idempotent — a normalised (all-day UNAVAILABLE) row plans nothing on a re-run', () => {
    const legacy = row()
    const first = planTimeOffBlockNormalisation([legacy], '2026-12-08')
    expect(first).toHaveLength(1)

    const normalised: TimeOffBlockRow = { ...legacy, type: 'UNAVAILABLE', isAllDay: true, segments: null }
    expect(planTimeOffBlockNormalisation([normalised], '2026-12-08')).toEqual([])
  })
})
