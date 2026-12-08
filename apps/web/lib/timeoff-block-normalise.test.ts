import { describe, it, expect } from 'vitest'
import {
  planTimeOffBlockNormalisation,
  runTimeOffBlockNormalisation,
  timeOffNeedsBlocking,
  timeOffNormaliseComment,
  type TimeOffBlockRow,
  type TimeOffBlockStore,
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

describe('runTimeOffBlockNormalisation (conditional write)', () => {
  interface LiveRow extends TimeOffBlockRow {
    deletedAt: Date | null
  }

  function liveRow(over: Partial<LiveRow> = {}): LiveRow {
    return { ...row(over), deletedAt: null }
  }

  /** Mimics the script's `updateMany`: re-checks the live time-off condition. */
  function memoryStore(rows: LiveRow[]) {
    const comments: { id: string; body: string }[] = []
    const store: TimeOffBlockStore = {
      listRows: async () => rows.map((r) => ({ ...r })),
      apply: async (action) => {
        const live = rows.find((r) => r.id === action.row.id)
        if (!live || live.deletedAt || !live.timeOff) return false
        live.type = 'UNAVAILABLE'
        live.isAllDay = true
        live.segments = null
        live.startTime = null
        live.endTime = null
        comments.push({ id: live.id, body: action.comment })
        return true
      },
    }
    return { store, rows, comments }
  }

  it('normalises each planned row and writes one SYSTEM comment per change', async () => {
    const { store, rows, comments } = memoryStore([
      liveRow({ id: 'a1' }),
      liveRow({ id: 'a2', status: 'PENDING' }),
    ])

    const result = await runTimeOffBlockNormalisation(store, '2026-12-08')

    expect(result).toEqual({ planned: 2, normalised: 2, skipped: 0 })
    expect(rows.every((r) => r.type === 'UNAVAILABLE' && r.isAllDay && r.segments === null)).toBe(true)
    expect(comments).toEqual([
      { id: 'a1', body: timeOffNormaliseComment('2026-12-08') },
      { id: 'a2', body: timeOffNormaliseComment('2026-12-08') },
    ])
  })

  it('skips a row changed after planning and writes no comment for it', async () => {
    const rows: LiveRow[] = [liveRow({ id: 'a1' })]
    const comments: string[] = []
    const store: TimeOffBlockStore = {
      listRows: async () => {
        const snapshot = rows.map((r) => ({ ...r }))
        // Simulate a concurrent edit between the plan and the write.
        rows[0] = { ...rows[0], timeOff: false }
        return snapshot
      },
      apply: async (action) => {
        const live = rows.find((r) => r.id === action.row.id)
        if (!live || live.deletedAt || !live.timeOff) return false
        live.type = 'UNAVAILABLE'
        comments.push(action.comment)
        return true
      },
    }

    const result = await runTimeOffBlockNormalisation(store, '2026-12-08')

    expect(result).toEqual({ planned: 1, normalised: 0, skipped: 1 })
    expect(comments).toEqual([])
  })

  it('never touches a DECLINED row and writes no comment for it', async () => {
    const { store, rows, comments } = memoryStore([
      liveRow({ status: 'DECLINED' }),
      liveRow({ id: 'b1', status: 'APPROVED' }),
    ])

    const result = await runTimeOffBlockNormalisation(store, '2026-12-08')

    expect(result).toEqual({ planned: 1, normalised: 1, skipped: 1 })
    expect(rows[0].type).toBe('AVAILABLE')
    expect(comments.map((c) => c.id)).toEqual(['b1'])
  })

  it('is idempotent: a second run plans nothing and writes no comment', async () => {
    const { store, rows, comments } = memoryStore([liveRow()])

    expect(await runTimeOffBlockNormalisation(store, '2026-12-08')).toEqual({ planned: 1, normalised: 1, skipped: 0 })
    expect(await runTimeOffBlockNormalisation(store, '2026-12-08')).toEqual({ planned: 0, normalised: 0, skipped: 1 })

    expect(comments).toHaveLength(1)
    expect(rows[0].type).toBe('UNAVAILABLE')
  })
})
