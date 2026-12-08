import { describe, it, expect, vi, beforeEach } from 'vitest'

const { db } = vi.hoisted(() => {
  const db = {
    staffAvailability: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      createMany: vi.fn(),
      groupBy: vi.fn(),
    },
    availabilityEditRequest: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    availabilityComment: {
      findFirst: vi.fn(),
    },
    availabilityLockEvent: {
      createMany: vi.fn(),
    },
    venue: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  }
  return { db }
})

vi.mock('@hospo-ops/db', () => ({ prisma: db, Prisma: { DbNull: null } }))

import {
  applyEditRequest,
  buildAvailabilityPayload,
  cancelPendingAvailability,
  clearAvailability,
  executeSet,
  loadPendingRequests,
  mapAvailabilityEntry,
  mapEditRequest,
  markEditRequestApplied,
  planClear,
  planSet,
  requestSeriesRemoval,
  saveAvailability,
  supersedeRequestsCoveredBy,
  unlockAvailabilityDays,
  withdrawEditRequest,
  type AvailabilityPayload,
  type AvailabilityPlan,
} from '@/lib/availability.server'
import { SERIES_HORIZON_WEEKS, TIME_OFF_BLOCKS_ERROR, WORKER_EDIT_SCOPES, type AvailabilitySnapshot } from '@/lib/availability'

const day = (key: string) => new Date(`${key}T00:00:00Z`)

const gate = { todayKey: '2026-10-08', lockDays: 0, bypass: false }
const workerGate = { ...gate, allowedScopes: WORKER_EDIT_SCOPES }
const adminGate = { todayKey: '2026-10-08', lockDays: 0, bypass: true }

const payload: AvailabilityPayload = {
  isAllDay: true,
  type: 'UNAVAILABLE',
  windows: [],
  timeOff: false,
  notes: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  db.staffAvailability.findMany.mockResolvedValue([])
  db.staffAvailability.findUnique.mockResolvedValue(null)
  db.staffAvailability.updateMany.mockResolvedValue({ count: 0 })
  db.staffAvailability.createMany.mockResolvedValue({ count: 0 })
  db.availabilityEditRequest.create.mockResolvedValue({ id: 'req1' })
  db.availabilityEditRequest.findFirst.mockResolvedValue(null)
  db.availabilityEditRequest.findMany.mockResolvedValue([])
  db.availabilityEditRequest.updateMany.mockResolvedValue({ count: 0 })
  db.availabilityComment.findFirst.mockResolvedValue(null)
  db.availabilityLockEvent.createMany.mockResolvedValue({ count: 0 })
  db.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db))
})

describe('buildAvailabilityPayload', () => {
  it('rejects an invalid all-day state and empty windows', () => {
    expect(buildAvailabilityPayload({ isAllDay: true, type: 'PREFERRED' })).toEqual({ ok: false, error: 'CHOOSE AVAILABLE OR UNAVAILABLE' })
    expect(buildAvailabilityPayload({ isAllDay: false, windows: [] })).toEqual({ ok: false, error: 'ADD AT LEAST ONE TIME WINDOW' })
  })

  it('auto-complements windowed days', () => {
    const out = buildAvailabilityPayload({ isAllDay: false, windows: [{ type: 'AVAILABLE', startTime: '07:00', endTime: '15:00' }] })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.payload.windows).toEqual([
      { type: 'UNAVAILABLE', startTime: '00:00', endTime: '07:00' },
      { type: 'AVAILABLE', startTime: '07:00', endTime: '15:00' },
      { type: 'UNAVAILABLE', startTime: '15:00', endTime: '24:00' },
    ])
    expect(out.payload.type).toBe('UNAVAILABLE')
  })

  it('rejects time off that blocks no time (#266)', () => {
    expect(buildAvailabilityPayload({ isAllDay: true, type: 'AVAILABLE', timeOff: true }))
      .toEqual({ ok: false, error: TIME_OFF_BLOCKS_ERROR })
    expect(buildAvailabilityPayload({
      isAllDay: false,
      timeOff: true,
      windows: [{ type: 'AVAILABLE', startTime: '00:00', endTime: '24:00' }],
    })).toEqual({ ok: false, error: TIME_OFF_BLOCKS_ERROR })
  })

  it('accepts a time-off day that blocks some time — including a half day', () => {
    expect(buildAvailabilityPayload({ isAllDay: true, type: 'UNAVAILABLE', timeOff: true }).ok).toBe(true)
    const half = buildAvailabilityPayload({
      isAllDay: false,
      timeOff: true,
      windows: [
        { type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' },
        { type: 'AVAILABLE', startTime: '12:00', endTime: '24:00' },
      ],
    })
    expect(half.ok).toBe(true)
  })
})

describe('planSet / planClear', () => {
  it('plans a standalone future day', async () => {
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-15', payload, repeat: null, scope: null, seriesId: null },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-15'])
    expect(out.plan.seriesId).toBeNull()
    expect(out.plan.syncSeriesEnd).toBe(false)
  })

  it('refuses a past or locked standalone day for workers', async () => {
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-01', payload, repeat: null, scope: null, seriesId: null },
      gate,
    )
    expect(out).toEqual({ ok: false, error: 'THIS DAY IS IN THE PAST OR LOCKED' })
  })

  it('materialises a new weekly series with an end date', async () => {
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-15', payload, repeat: { weeks: 3 }, scope: null, seriesId: null },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-15', '2026-10-22', '2026-10-29'])
    expect(out.plan.seriesId).toBeTruthy()
    expect(out.plan.seriesEndDate).toBe('2026-10-29')
  })

  it('materialises a no-end series to the horizon', async () => {
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-15', payload, repeat: { noEnd: true }, scope: null, seriesId: null },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toHaveLength(SERIES_HORIZON_WEEKS)
    expect(out.plan.seriesEndDate).toBeNull()
  })

  it('a FROM edit skips past occurrences and trims when the series shrinks', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: day('2026-09-24'), seriesEndDate: day('2026-11-05') },
      { date: day('2026-10-01'), seriesEndDate: day('2026-11-05') },
      { date: day('2026-10-15'), seriesEndDate: day('2026-11-05') },
      { date: day('2026-10-22'), seriesEndDate: day('2026-11-05') },
      { date: day('2026-10-29'), seriesEndDate: day('2026-11-05') },
    ])
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-15', payload, repeat: { weeks: 2 }, scope: 'FROM', seriesId: 's1' },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-15', '2026-10-22'])
    expect(out.plan.removeDates).toEqual(['2026-10-29'])
    expect(out.plan.seriesEndDate).toBe('2026-10-22')
    expect(out.plan.syncSeriesEnd).toBe(true)
  })

  it('a FROM clear leaves the earlier series intact and patches its end', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: day('2026-10-01'), seriesEndDate: null },
      { date: day('2026-10-15'), seriesEndDate: null },
      { date: day('2026-10-22'), seriesEndDate: null },
    ])
    const out = await planClear(
      { staffId: 'st1', dateKey: '2026-10-15', scope: 'FROM', seriesId: 's1' },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.removeDates).toEqual(['2026-10-15', '2026-10-22'])
    expect(out.plan.syncSeriesEnd).toBe(true)
  })
})

describe('series day detach (THIS scope)', () => {
  const fixture = [
    { date: day('2026-10-01'), seriesEndDate: day('2026-10-22') },
    { date: day('2026-10-08'), seriesEndDate: day('2026-10-22') },
    { date: day('2026-10-15'), seriesEndDate: day('2026-10-22') },
    { date: day('2026-10-22'), seriesEndDate: day('2026-10-22') },
  ]

  it('plans a THIS edit as a standalone row', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-08', payload, repeat: null, scope: 'THIS', seriesId: 's1' },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-08'])
    expect(out.plan.seriesId).toBeNull()
    expect(out.plan.seriesEndDate).toBeNull()
    expect(out.plan.syncSeriesId).toBe('s1')
    expect(out.plan.syncSeriesEnd).toBe(false)
  })

  it('re-pins the series end when the final occurrence detaches', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-22', payload, repeat: null, scope: 'THIS', seriesId: 's1' },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.syncSeriesId).toBe('s1')
    expect(out.plan.syncSeriesEnd).toBe(true)
  })

  it('a worker FROM edit writes from the anchor onwards in place and keeps the series', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-08', payload, repeat: null, scope: 'FROM', seriesId: 's1' },
      workerGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-08', '2026-10-15', '2026-10-22'])
    expect(out.plan.seriesId).toBe('s1')
    expect(out.plan.syncSeriesId).toBeNull()
    expect(out.plan.syncSeriesEnd).toBe(false)
  })

  it('a worker THIS edit still detaches just the clicked day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-15', payload, repeat: null, scope: 'THIS', seriesId: 's1' },
      workerGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-15'])
    expect(out.plan.seriesId).toBeNull()
    expect(out.plan.syncSeriesId).toBe('s1')
  })

  it('rejects a past anchor for a worker series edit', async () => {
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-09-24', payload, repeat: null, scope: 'FROM', seriesId: 's1' },
      workerGate,
    )
    expect(out).toEqual({ ok: false, error: 'THAT DAY IS IN THE PAST' })
  })

  it('does not re-pin an open-ended series when its last occurrence detaches', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: day('2026-10-01'), seriesEndDate: null },
      { date: day('2026-10-08'), seriesEndDate: null },
    ])
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-08', payload, repeat: null, scope: 'THIS', seriesId: 's1' },
      gate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.syncSeriesEnd).toBe(false)
  })

  it('a THIS save writes the row without the series link', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', raw: payload, repeat: null, scope: 'THIS', seriesId: 's1', reason: null },
      gate,
    )
    expect(out).toMatchObject({ mode: 'SAVED' })
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.seriesId).toBeNull()
    expect(data.seriesEndDate).toBeNull()
  })
})

describe('saveAvailability approval rules', () => {
  it('files an edit request when an APPROVED day is touched', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: 'SWAP' },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    // The current row is loaded with the fields the no-op check + protection need.
    const where = db.staffAvailability.findMany.mock.calls[0][0].where
    expect(where.date.in).toEqual([day('2026-10-15')])
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    const create = db.availabilityEditRequest.create.mock.calls[0][0]
    expect(create.data.action).toBe('SET')
    expect(create.data.reason).toBe('SWAP')
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('writes an unapproved block-out directly as PENDING', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('PENDING')
    expect(data.segments).toBeNull()
  })

  it('auto-approves a pure available day', async () => {
    const raw = { isAllDay: true, type: 'AVAILABLE' }
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.status).toBe('APPROVED')
  })

  it('an admin bypass skips the request path and stamps APPROVED', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.status).toBe('APPROVED')
  })

  it('files a clear request for an approved day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])
    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(out).toMatchObject({ mode: 'REQUEST' })
    const plan = db.availabilityEditRequest.create.mock.calls[0][0].data.payload
    expect(plan.action).toBe('CLEAR')
    expect(plan.removeDates).toEqual(['2026-10-15'])
  })
})

describe('previous state capture (#250)', () => {
  const approvedAvailable = (over: Record<string, unknown> = {}) => ({
    date: day('2026-10-15'),
    type: 'AVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: false,
    status: 'APPROVED',
    lockedAt: null,
    previousState: null,
    ...over,
  })
  const windowedPayload: AvailabilityPayload = {
    isAllDay: false,
    type: 'AVAILABLE',
    windows: [{
      type: 'AVAILABLE', startTime: '09:00', endTime: '17:00',
    }],
    timeOff: false,
    notes: null,
  }


  it('stores the replaced APPROVED day when a PENDING declaration overwrites it', async () => {
    db.staffAvailability.findMany.mockResolvedValue([approvedAvailable()])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    // The plan loader must ask for the stored snapshot so a chain of pending
    // edits can keep the earliest one.
    expect(db.staffAvailability.findMany.mock.calls[0][0].select.previousState).toBe(true)
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('PENDING')
    expect(data.declinedAt).toBeNull()
    expect(data.previousState).toEqual({
      status: 'APPROVED',
      type: 'AVAILABLE',
      isAllDay: true,
      windows: [],
      timeOff: false,
    })
  })

  it('preserves the earliest snapshot on a second PENDING write', async () => {
    const firstSnapshot = {
      status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false,
    }
    db.staffAvailability.findMany.mockResolvedValue([
      approvedAvailable({ status: 'PENDING', previousState: firstSnapshot }),
    ])

    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: windowedPayload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('PENDING')
    expect(data.previousState).toEqual(firstSnapshot)
  })

  it('captures nothing for a brand-new day or a declined day', async () => {
    db.staffAvailability.findMany.mockResolvedValue([
      approvedAvailable({ status: 'DECLINED', previousState: { status: 'DECLINED' } }),
    ])

    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: windowedPayload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.previousState).toBeNull()
  })

  it('clears both markers on an APPROVED (admin) write', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('APPROVED')
    expect(data.previousState).toBeNull()
    expect(data.declinedAt).toBeNull()
  })

  it('does not snapshot a protected write that becomes an edit request', async () => {
    db.staffAvailability.findMany.mockResolvedValue([
      approvedAvailable({ type: 'UNAVAILABLE', timeOff: true }),
    ])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: 'SWAP' },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('executeSet groups write dates by their distinct snapshots', async () => {
    const plan: AvailabilityPlan = {
      action: 'SET',
      anchor: '2026-10-15',
      scope: 'THIS',
      availability: { isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: false, notes: null },
      writeDates: ['2026-10-15', '2026-10-16'],
      removeDates: [],
      seriesId: null,
      syncSeriesId: null,
      seriesStartDate: null,
      seriesEndDate: null,
      syncSeriesEnd: false,
      takeoverSeriesIds: [],
      mergeSeriesIds: [],
      unlockDates: [],
    }
    const first: AvailabilitySnapshot = {
      status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false,
    }
    const second: AvailabilitySnapshot = {
      status: 'APPROVED', type: 'UNAVAILABLE', isAllDay: true, windows: [], timeOff: false,
    }
    const previousStates = new Map<string, AvailabilitySnapshot | null>([
      ['2026-10-15', first],
      ['2026-10-16', second],
    ])
    // Both dates already exist, so the transaction only updates (no creates).
    db.staffAvailability.findMany.mockResolvedValue([
      { date: day('2026-10-15') },
      { date: day('2026-10-16') },
    ])

    await executeSet('st1', 'v1', plan, 'PENDING', undefined, { previousStates })

    expect(db.staffAvailability.updateMany).toHaveBeenCalledTimes(2)
    const writes = db.staffAvailability.updateMany.mock.calls.map((c) => c[0])
    expect(writes[0].where.date.in).toEqual([day('2026-10-15')])
    expect(writes[0].data.previousState).toEqual(first)
    expect(writes[0].data.declinedAt).toBeNull()
    expect(writes[1].where.date.in).toEqual([day('2026-10-16')])
    expect(writes[1].data.previousState).toEqual(second)
    // The grouping must not invent duplicate rows.
    expect(db.staffAvailability.createMany).not.toHaveBeenCalled()
  })
})

describe('no change, no request', () => {
  const current = (over: Record<string, unknown> = {}) => ({
    date: day('2026-10-15'),
    type: 'AVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: false,
    status: 'APPROVED',
    lockedAt: null,
    ...over,
  })
  const availableRaw = { isAllDay: true, type: 'AVAILABLE' }

  it('returns UNCHANGED and writes nothing when the values already match', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([current()])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: availableRaw, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'UNCHANGED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.staffAvailability.createMany).not.toHaveBeenCalled()
  })

  it('returns UNCHANGED before the cut-off can turn an identical save into a request', async () => {
    const cutoffGate = { ...gate, cutoff: { day: 4, time: '17:00' }, nowMinutes: 18 * 60 }
    db.staffAvailability.findMany.mockResolvedValueOnce([current({ date: day('2026-10-11') })])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-11', raw: availableRaw, repeat: null, scope: null, seriesId: null, reason: null },
      cutoffGate,
    )

    expect(out).toMatchObject({ mode: 'UNCHANGED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('still files a request for a real change past the cut-off', async () => {
    const cutoffGate = { ...gate, cutoff: { day: 4, time: '17:00' }, nowMinutes: 18 * 60 }
    db.staffAvailability.findMany.mockResolvedValueOnce([current({ date: day('2026-10-11'), type: 'UNAVAILABLE' })])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-11', raw: availableRaw, repeat: null, scope: null, seriesId: null, reason: null },
      cutoffGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('treats a DECLINED day as a change so a worker can re-declare it', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([current({ status: 'DECLINED' })])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: availableRaw, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
  })

  it('does not short-circuit an identical admin save (it may confirm a declaration)', async () => {
    // Bypass never loads the current rows; the write still happens.
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: availableRaw, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )

    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.status).toBe('APPROVED')
  })

  it('returns UNCHANGED when clearing a day that is already empty', async () => {
    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'UNCHANGED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('trims a partially overlapping older request instead of superseding it', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([current({ type: 'UNAVAILABLE', timeOff: true })])
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([{
      id: 'older', seriesId: 's1', date: day('2026-10-15'), action: 'SET',
      payload: {
        action: 'SET', anchor: '2026-10-15', scope: 'FROM', seriesId: 's1',
        writeDates: ['2026-10-15', '2026-10-22'], removeDates: [],
      },
    }])

    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(db.availabilityEditRequest.updateMany).not.toHaveBeenCalled()
    const update = db.availabilityEditRequest.update.mock.calls[0][0]
    expect(update.where.id).toBe('older')
    expect(update.data.payload.writeDates).toEqual(['2026-10-22'])
    // The trimmed request keeps its plan shape + series identity.
    expect(update.data.payload.anchor).toBe('2026-10-15')
    expect(update.data.payload.scope).toBe('FROM')
    expect(update.data.payload.seriesId).toBe('s1')
    expect(update.data.payload.action).toBe('SET')
    // The NEW request's payload is not mutated by the trim of the older one.
    const created = db.availabilityEditRequest.create.mock.calls[0][0].data.payload
    expect(created.writeDates).toEqual(['2026-10-15'])
    expect(created.writeDates).not.toContain('2026-10-22')
  })
})

describe('protection predicates', () => {
  it('protects an APPROVED time-off day even when its windows are AVAILABLE', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'AVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: { isAllDay: true, type: 'UNAVAILABLE' }, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
  })

  it('protects an APPROVED UNAVAILABLE block-out even without time off', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: null,
    }])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: { isAllDay: true, type: 'AVAILABLE' }, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
  })

  it('does NOT protect an APPROVED AVAILABLE day without time off — the change saves directly', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'AVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: null,
    }])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: { isAllDay: true, type: 'UNAVAILABLE' }, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
  })
})

describe('live time off protection (#266)', () => {
  const timeOffRow = (over: Record<string, unknown> = {}) => ({
    date: day('2026-10-15'),
    type: 'UNAVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: true,
    status: 'PENDING',
    lockedAt: null,
    ...over,
  })
  const fullyAvailable = { isAllDay: true, type: 'AVAILABLE' }

  it('files a request instead of overwriting a PENDING time-off day with a fully available day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([timeOffRow()])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: fullyAvailable, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('keeps a PENDING time-off day protected even when the proposal removes only the leave', async () => {
    const current = timeOffRow({
      isAllDay: false,
      segments: [{ type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' }],
    })

    // Fully free, so the leave disappears — still a request.
    db.staffAvailability.findMany.mockResolvedValueOnce([current])
    const free = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: fullyAvailable, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(free).toMatchObject({ mode: 'REQUEST' })
  })

  it('saves a change that only moves the blocked window directly', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      timeOffRow({
        isAllDay: false,
        segments: [{ type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' }],
      }),
    ])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15',
        raw: {
          isAllDay: false,
          timeOff: true,
          windows: [{ type: 'UNAVAILABLE', startTime: '00:00', endTime: '10:00' }],
        },
        repeat: null, scope: null, seriesId: null, reason: null,
      },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
  })

  it('treats an APPROVED time-off day as protected (request, as today)', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([timeOffRow({ status: 'APPROVED' })])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: fullyAvailable, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('turns a series plan that touches a time-off date into one request', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([
        { date: day('2026-10-15'), seriesEndDate: null },
        { date: day('2026-10-22'), seriesEndDate: null },
      ])
      // series-start / conflict detection reads (no other series, no locks)
      .mockResolvedValueOnce([])
      // the plan's current rows: the 10-22 time-off day is protected
      .mockResolvedValueOnce([timeOffRow({ date: day('2026-10-22') })])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15',
        raw: fullyAvailable, repeat: null, scope: 'FROM', seriesId: 's1', reason: null,
      },
      workerGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('rejects an admin fully available time-off save without filing a request', async () => {
    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15',
        raw: { isAllDay: true, type: 'AVAILABLE', timeOff: true },
        repeat: null, scope: null, seriesId: null, reason: null,
      },
      adminGate,
    )

    expect(out).toEqual({ error: TIME_OFF_BLOCKS_ERROR })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })
})

describe('day-level locking', () => {
  const fixture = [
    { date: day('2026-10-15'), seriesEndDate: day('2026-10-29') },
    { date: day('2026-10-22'), seriesEndDate: day('2026-10-29') },
    { date: day('2026-10-29'), seriesEndDate: day('2026-10-29') },
  ]

  it('files a request when a worker writes a locked day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'AVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: new Date(),
    }])
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('files a request when a worker clears a locked day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: new Date(),
    }])
    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('clamps a worker ALL series edit to THIS (never widens the edit)', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-10-22', payload, repeat: null, scope: 'ALL', seriesId: 's1' },
      workerGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-10-22'])
    expect(out.plan.seriesId).toBeNull()
    expect(out.plan.syncSeriesId).toBe('s1')
  })

  it('clamps a worker ALL series clear to THIS', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)
    const out = await planClear(
      { staffId: 'st1', dateKey: '2026-10-22', scope: 'ALL', seriesId: 's1' },
      workerGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.removeDates).toEqual(['2026-10-22'])
    expect(out.plan.scope).toBe('THIS')
  })

  it('refuses an admin single-day save on a locked day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }])
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )
    expect(out).toEqual({ error: 'LOCKED — UNLOCK FIRST', locked: ['2026-10-15'] })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('refuses an admin single-day clear on a locked day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }])
    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', scope: null, seriesId: null, reason: null },
      adminGate,
    )
    expect(out).toEqual({ error: 'LOCKED — UNLOCK FIRST', locked: ['2026-10-15'] })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('does not partially write a locked series: 409 first, then unlock-and-continue on confirmation', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce(fixture)
      // loadTargetDateRows: 10-22 is locked; the other target dates exist but are unlocked
      .mockResolvedValueOnce([
        { date: day('2026-10-15'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: null },
        { date: day('2026-10-22'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: new Date() },
        { date: day('2026-10-29'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: null },
      ])
      // second planSet: the same reads again for the confirmed retry
      .mockResolvedValueOnce(fixture)
      .mockResolvedValueOnce([
        { date: day('2026-10-15'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: null },
        { date: day('2026-10-22'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: new Date() },
        { date: day('2026-10-29'), seriesId: 's1', seriesStartDate: null, seriesEndDate: day('2026-10-29'), lockedAt: null },
      ])
      // executeSet's internal unlock re-reads the rows that are still locked.
      .mockResolvedValueOnce([{ date: day('2026-10-22') }])

    const first = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: 'ALL', seriesId: 's1', reason: null },
      adminGate,
    )
    expect(first).toMatchObject({ mode: 'CONFLICT', needs: 'LOCKED', locked: ['2026-10-22'] })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()

    const second = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: 'ALL', seriesId: 's1', reason: null,
        confirmUnlock: true,
      },
      adminGate,
    )
    expect(second).toMatchObject({ mode: 'SAVED' })
    const calls = db.staffAvailability.updateMany.mock.calls.map((c) => c[0] as {
      data?: Record<string, unknown>
      where?: { date?: { in?: unknown } }
    })
    // The unlock clears only the listed locked day, then the series writes all
    // of its dates (no partial write, no skipped count).
    expect(calls[0].data).toMatchObject({ lockedAt: null, lockedById: null, lockedReason: null })
    expect(calls[0].where?.date?.in).toEqual([day('2026-10-22')])
    const write = calls.find((c) => c.data?.seriesId === 's1')
    expect(write?.where?.date?.in).toEqual([day('2026-10-15'), day('2026-10-22'), day('2026-10-29')])
  })

  it('stamps the lock fields when an admin saves with lockById', async () => {
    await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null,
        reason: null, lockById: 'admin1', lockReason: 'CONFIRMED',
      },
      adminGate,
    )
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('admin1')
    expect(data.lockedReason).toBe('CONFIRMED')
  })
})

describe('weekly request cut-off', () => {
  const cutoffGate = { ...gate, cutoff: { day: 4, time: '17:00' }, nowMinutes: 10 * 60 }

  it('files a request for a week past its cut-off even with no approved rows', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-11', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      cutoffGate,
    )
    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('still writes a week before its cut-off', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      cutoffGate,
    )
    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
  })

  it('flips to request mode once the deadline time passes', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: { isAllDay: true, type: 'AVAILABLE' }, repeat: null, scope: null, seriesId: null, reason: null },
      { ...cutoffGate, nowMinutes: 18 * 60 },
    )
    expect(out).toMatchObject({ mode: 'REQUEST' })
  })

  it('files a clear request for a day past its cut-off', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-11'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: null,
    }])
    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-11', scope: null, seriesId: null, reason: null },
      cutoffGate,
    )
    expect(out).toMatchObject({ mode: 'REQUEST' })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
  })

  it('admin bypass ignores the cut-off', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-11', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      { ...adminGate, cutoff: { day: 4, time: '17:00' }, nowMinutes: 18 * 60 },
    )
    expect(out).toMatchObject({ mode: 'SAVED' })
  })
})

describe('requestSeriesRemoval', () => {
  const series = [
    { date: day('2026-10-01'), seriesEndDate: null },
    { date: day('2026-10-15'), seriesEndDate: null },
    { date: day('2026-10-22'), seriesEndDate: null },
  ]

  it('always files a CLEAR/FROM request and never executes the clear', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce(series)
      .mockResolvedValueOnce([])

    const out = await requestSeriesRemoval(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', seriesId: 's1', reason: 'MOVING' },
      workerGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1', skipped: [] })
    expect(db.availabilityEditRequest.create).toHaveBeenCalledTimes(1)
    const data = db.availabilityEditRequest.create.mock.calls[0][0].data
    expect(data.action).toBe('CLEAR')
    expect(data.seriesId).toBe('s1')
    expect(data.payload.scope).toBe('FROM')
    expect(data.payload.removeDates).toEqual(['2026-10-15', '2026-10-22'])
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('skips manager-locked days and reports them', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce(series)
      .mockResolvedValueOnce([{ date: day('2026-10-15') }])

    const out = await requestSeriesRemoval(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', seriesId: 's1', reason: null },
      workerGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', skipped: ['2026-10-15'] })
    const plan = db.availabilityEditRequest.create.mock.calls[0][0].data.payload
    expect(plan.removeDates).toEqual(['2026-10-22'])
  })

  it('rejects a duplicate pending removal for the same series with a 409', async () => {
    db.availabilityEditRequest.findFirst.mockResolvedValueOnce({ id: 'existing' })

    const out = await requestSeriesRemoval(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', seriesId: 's1', reason: null },
      workerGate,
    )

    expect(out).toEqual({ error: 'SERIES REMOVAL ALREADY REQUESTED', status: 409 })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
  })

  it('rejects a past anchor before doing any work', async () => {
    const out = await requestSeriesRemoval(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-01', seriesId: 's1', reason: null },
      workerGate,
    )

    expect(out).toEqual({ error: 'THAT DAY IS IN THE PAST', status: 400 })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
  })

  it('reports an unknown series as a 400', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const out = await requestSeriesRemoval(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', seriesId: 's1', reason: null },
      workerGate,
    )

    expect(out).toMatchObject({ error: 'SERIES NOT FOUND', status: 400 })
    expect(db.availabilityEditRequest.create).not.toHaveBeenCalled()
  })
})

describe('mapEditRequest', () => {
  it('exposes every target date, not only the anchor', () => {
    const mapped = mapEditRequest({
      id: 'r1',
      staffId: 'st1',
      venueId: 'v1',
      scope: 'FROM',
      date: day('2026-10-15'),
      seriesId: 's1',
      action: 'SET',
      payload: { writeDates: ['2026-10-15', '2026-10-22'], removeDates: ['2026-10-01'] },
      reason: null,
      status: 'PENDING',
      reviewNote: null,
      createdAt: new Date('2026-10-01T00:00:00Z'),
    })

    expect(mapped.date).toBe('2026-10-15')
    expect(mapped.targetDates).toEqual(['2026-10-01', '2026-10-15', '2026-10-22'])
  })
})

describe('loadPendingRequests', () => {
  const request = (over: Record<string, unknown>) => ({
    id: 'r',
    staffId: 'st1',
    venueId: 'v1',
    scope: 'THIS',
    date: day('2026-10-15'),
    seriesId: null,
    action: 'SET',
    payload: null,
    reason: null,
    status: 'PENDING',
    reviewNote: null,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    ...over,
  })

  it('keeps a request anchored before the range when it targets a visible day', async () => {
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([
      request({
        id: 'earlier-anchor',
        date: day('2026-09-01'),
        payload: {
          action: 'SET', anchor: '2026-09-01', scope: 'FROM',
          writeDates: ['2026-09-01', '2026-10-16'], removeDates: [],
        },
      }),
      request({
        id: 'after-range',
        date: day('2026-10-22'),
        payload: { action: 'SET', anchor: '2026-10-22', scope: 'THIS', writeDates: ['2026-10-22'], removeDates: [] },
      }),
    ])

    const out = await loadPendingRequests('st1', '2026-10-15', '2026-10-21')

    expect(out.map((r) => r.id)).toEqual(['earlier-anchor'])
    // The anchor may be before the range, so only an upper bound is applied.
    const where = db.availabilityEditRequest.findMany.mock.calls[0][0].where
    expect(where.date.lte).toBeInstanceOf(Date)
    expect(where.date.gte).toBeUndefined()
  })

  it('judges a legacy request without dates by its anchor', async () => {
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([
      request({ id: 'legacy-outside', date: day('2026-09-01'), payload: null }),
      request({ id: 'legacy-inside', date: day('2026-10-16'), payload: null }),
    ])

    const out = await loadPendingRequests('st1', '2026-10-15', '2026-10-21')

    expect(out.map((r) => r.id)).toEqual(['legacy-inside'])
  })
})

describe('apply-time guard', () => {
  const pendingSet = (over: Record<string, unknown> = {}) => ({
    id: 'r1',
    staffId: 'st1',
    venueId: 'v1',
    status: 'PENDING',
    deletedAt: null,
    scope: 'THIS',
    action: 'SET',
    payload: {
      action: 'SET',
      anchor: '2026-10-15',
      scope: 'THIS',
      availability: payload,
      writeDates: ['2026-10-15'],
      removeDates: [],
      seriesId: null,
      syncSeriesId: null,
      seriesEndDate: null,
      syncSeriesEnd: false,
    },
    ...over,
  })

  it('skips dates that are now past or manager-locked when applying', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({
      id: 'r1',
      staffId: 'st1',
      venueId: 'v1',
      status: 'PENDING',
      deletedAt: null,
      action: 'CLEAR',
      payload: {
        action: 'CLEAR',
        anchor: '2026-10-08',
        scope: 'FROM',
        availability: null,
        writeDates: [],
        removeDates: ['2026-10-01', '2026-10-15', '2026-10-22'],
        seriesId: 's1',
        syncSeriesId: null,
        seriesEndDate: null,
        syncSeriesEnd: false,
      },
    })
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: true, skipped: ['2026-10-01', '2026-10-15'], wrote: 1 })
    expect(db.staffAvailability.updateMany.mock.calls[0][0].where.date.in).toEqual([day('2026-10-22')])
    expect(db.availabilityEditRequest.update).toHaveBeenCalled()
  })

  it('does not apply an all-locked SET and leaves the request PENDING', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce(pendingSet())
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: false, reason: 'LOCKED', skipped: ['2026-10-15'], wrote: 0 })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.staffAvailability.createMany).not.toHaveBeenCalled()
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })

  it('does not re-pin a series end when every clear target is locked', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({
      id: 'r1',
      staffId: 'st1',
      venueId: 'v1',
      status: 'PENDING',
      deletedAt: null,
      action: 'CLEAR',
      payload: {
        action: 'CLEAR',
        anchor: '2026-10-15',
        scope: 'FROM',
        availability: null,
        writeDates: [],
        removeDates: ['2026-10-15', '2026-10-22'],
        seriesId: 's1',
        syncSeriesId: null,
        seriesEndDate: null,
        syncSeriesEnd: true,
      },
    })
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }, { date: day('2026-10-22') }])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: false, reason: 'LOCKED', skipped: ['2026-10-15', '2026-10-22'], wrote: 0 })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })

  it('reports PAST when every target is before today', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce(pendingSet({
      payload: {
        action: 'SET', anchor: '2026-10-01', scope: 'THIS', availability: payload,
        writeDates: ['2026-10-01'], removeDates: [], seriesId: null,
        syncSeriesId: null, seriesEndDate: null, syncSeriesEnd: false,
      },
    }))
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: false, reason: 'PAST', skipped: ['2026-10-01'], wrote: 0 })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })

  it('reports RESOLVED (not PAST) when the plan targets no dates at all', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce(pendingSet({
      payload: {
        action: 'SET', anchor: '2026-10-15', scope: 'THIS', availability: payload,
        writeDates: [], removeDates: [], seriesId: null,
        syncSeriesId: null, seriesEndDate: null, syncSeriesEnd: false,
      },
    }))

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: false, reason: 'RESOLVED', skipped: [], wrote: 0 })
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })

  it('locks a single-day THIS apply', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce(pendingSet())
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: true, skipped: [], wrote: 1 })
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('admin1')
  })

  it('does not lock a FROM/series apply', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce(pendingSet({
      scope: 'FROM',
      payload: {
        action: 'SET', anchor: '2026-10-15', scope: 'FROM', availability: payload,
        writeDates: ['2026-10-15', '2026-10-22'], removeDates: [], seriesId: 's1',
        syncSeriesId: null, seriesEndDate: null, syncSeriesEnd: false,
      },
    }))
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const out = await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })

    expect(out).toEqual({ applied: true, skipped: [], wrote: 2 })
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeNull()
    expect(data.lockedById).toBeNull()
  })
})

describe('availability notes', () => {
  const rawNote = { isAllDay: true, type: 'UNAVAILABLE', notes: '  NEED SUNDAY OFF  ' }

  it('writes the note on a normal saved day', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )
    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.notes).toBe('NEED SUNDAY OFF')
  })

  it('does not use the day note as the request reason when there is no worker comment', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    const data = db.availabilityEditRequest.create.mock.calls[0][0].data
    expect(data.payload.availability.notes).toBe('NEED SUNDAY OFF')
    expect(data.reason).toBeNull()
    expect(db.availabilityComment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        staffId: 'st1',
        date: day('2026-10-15'),
        source: 'WORKER_APP',
        deletedAt: null,
      }),
    }))
  })

  it('uses the newest WORKER_APP comment as the request reason', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])
    db.availabilityComment.findFirst.mockResolvedValueOnce({ body: 'VIA TXT' })

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    expect(db.availabilityEditRequest.create.mock.calls[0][0].data.reason).toBe('VIA TXT')
  })

  it('keeps an explicit request reason ahead of the worker comment', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])

    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: null, scope: null, seriesId: null, reason: 'SWAP' },
      gate,
    )

    expect(db.availabilityEditRequest.create.mock.calls[0][0].data.reason).toBe('SWAP')
    expect(db.availabilityComment.findFirst).not.toHaveBeenCalled()
  })

  it('writes the note on an admin override', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.notes).toBe('NEED SUNDAY OFF')
  })

  it('clears a stale review note when a save returns the day to PENDING', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('PENDING')
    expect(data.reviewNote).toBeNull()
    expect(data.reviewedAt).toBeNull()
    expect(data.reviewedById).toBeNull()
  })

  it('does not touch the review stamp on an admin override', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      adminGate,
    )

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('APPROVED')
    expect(data).not.toHaveProperty('reviewNote')
    expect(data).not.toHaveProperty('reviewedAt')
    expect(data).not.toHaveProperty('reviewedById')
  })

  it('copies the note to every occurrence of a series', async () => {
    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: rawNote, repeat: { weeks: 3 }, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    expect(db.staffAvailability.updateMany.mock.calls[0][0].data.notes).toBe('NEED SUNDAY OFF')
    const created = db.staffAvailability.createMany.mock.calls[0][0].data
    expect(created).toHaveLength(3)
    expect(created.every((row: { notes: string | null }) => row.notes === 'NEED SUNDAY OFF')).toBe(true)
  })

  it('preserves the note when an edit request is applied', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({
      id: 'r1',
      staffId: 'st1',
      venueId: 'v1',
      status: 'PENDING',
      deletedAt: null,
      scope: 'THIS',
      action: 'SET',
      payload: {
        action: 'SET',
        anchor: '2026-10-15',
        scope: 'THIS',
        availability: { isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: false, notes: 'NEED SUNDAY OFF' },
        writeDates: ['2026-10-15'],
        removeDates: [],
        seriesId: null,
        syncSeriesId: null,
        seriesEndDate: null,
        syncSeriesEnd: false,
      },
    })

    expect(await applyEditRequest('r1', 'admin1', null, { todayKey: '2026-10-08' })).toEqual({ applied: true, skipped: [], wrote: 1 })
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.notes).toBe('NEED SUNDAY OFF')
    // A single-day THIS apply is a manager confirmation: the day locks.
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('admin1')
  })

  it('marks a request APPLIED without executing its stored plan', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({
      id: 'r1', staffId: 'st1', venueId: 'v1', status: 'PENDING', deletedAt: null, action: 'SET', payload: {},
    })

    expect(await markEditRequestApplied('r1', 'admin1', 'OVERRODE MANUALLY')).toBe(true)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.staffAvailability.createMany).not.toHaveBeenCalled()
    const update = db.availabilityEditRequest.update.mock.calls[0][0]
    expect(update.data).toMatchObject({ status: 'APPLIED', reviewedById: 'admin1', reviewNote: 'OVERRODE MANUALLY' })
  })

  it('does not mark an already resolved request applied', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({
      id: 'r1', staffId: 'st1', status: 'APPLIED', deletedAt: null,
    })

    expect(await markEditRequestApplied('r1', 'admin1')).toBe(false)
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })
})

describe('cancelPendingAvailability / withdrawEditRequest', () => {
  it('cancels pending declarations by id', async () => {
    db.staffAvailability.updateMany.mockResolvedValueOnce({ count: 2 })
    const count = await cancelPendingAvailability({ venueId: 'v1', ids: ['a1', 'a2'] })

    expect(count).toBe(2)
    const call = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(call.where).toMatchObject({ id: { in: ['a1', 'a2'] }, venueId: 'v1', deletedAt: null, status: 'PENDING', lockedAt: null })
    expect(call.data.deletedAt).toBeInstanceOf(Date)
    // No actor → no invented attribution.
    expect(call.data.reviewedById).toBeUndefined()
    expect(call.data.reviewedAt).toBeUndefined()
  })

  it('stamps the cancelling manager on the existing review columns', async () => {
    db.staffAvailability.updateMany.mockResolvedValueOnce({ count: 1 })
    await cancelPendingAvailability({ venueId: 'v1', ids: ['a1'], actorId: 'm1' })

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.reviewedById).toBe('m1')
    expect(data.reviewedAt).toBeInstanceOf(Date)
    // Status/actor only — no synthetic review note.
    expect(data).not.toHaveProperty('reviewNote')
  })

  it('cancels a whole pending series when no ids are given', async () => {
    db.staffAvailability.updateMany.mockResolvedValueOnce({ count: 3 })
    const count = await cancelPendingAvailability({ venueId: 'v1', staffId: 'st1', seriesId: 's1' })

    expect(count).toBe(3)
    expect(db.staffAvailability.updateMany.mock.calls[0][0].where)
      .toMatchObject({ seriesId: 's1', staffId: 'st1', status: 'PENDING' })
  })

  it('cancels nothing without an id or a series target', async () => {
    expect(await cancelPendingAvailability({ venueId: 'v1' })).toBe(0)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('withdraws the worker\'s own pending request and records who withdrew it', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({ id: 'r1', staffId: 'st1', status: 'PENDING', deletedAt: null })
    expect(await withdrawEditRequest('r1', 'st1')).toBe(true)
    const data = db.availabilityEditRequest.update.mock.calls[0][0].data
    expect(data.status).toBe('DISCARDED')
    expect(data.deletedAt).toBeInstanceOf(Date)
    expect(data.reviewedById).toBe('st1')
    expect(data.reviewedAt).toBeInstanceOf(Date)
  })

  it('refuses another worker\'s request or an already-resolved one', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({ id: 'r1', staffId: 'st2', status: 'PENDING', deletedAt: null })
    expect(await withdrawEditRequest('r1', 'st1')).toBe(false)

    db.availabilityEditRequest.findUnique.mockResolvedValueOnce({ id: 'r1', staffId: 'st1', status: 'APPLIED', deletedAt: null })
    expect(await withdrawEditRequest('r1', 'st1')).toBe(false)
    expect(db.availabilityEditRequest.update).not.toHaveBeenCalled()
  })
})

describe('request superseding', () => {
  it('supersedes every older PENDING request that targets the new day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
      startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
    }])
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([
      { id: 'old-set', seriesId: null, date: day('2026-10-15'), action: 'SET', payload: null },
      { id: 'other-day', seriesId: null, date: day('2026-10-16'), action: 'SET', payload: null },
      { id: 'other-action', seriesId: null, date: day('2026-10-15'), action: 'CLEAR', payload: null },
    ])

    const out = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null },
      gate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    const call = db.availabilityEditRequest.updateMany.mock.calls[0][0]
    expect(call.where.id.in).toEqual(['old-set', 'other-action'])
    expect(call.data).toMatchObject({ status: 'SUPERSEDED', reviewNote: 'SUPERSEDED BY A NEWER REQUEST' })
  })

  it('supersedes every older PENDING request on the same day, whatever its series', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([
        { date: day('2026-10-15'), seriesEndDate: null },
        { date: day('2026-10-22'), seriesEndDate: null },
      ])
      .mockResolvedValueOnce([{
        date: day('2026-10-15'), type: 'UNAVAILABLE', isAllDay: true,
        startTime: null, endTime: null, segments: null, timeOff: true, status: 'APPROVED', lockedAt: null,
      }])
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([
      { id: 'old-clear', seriesId: 's1', date: day('2026-10-15'), action: 'CLEAR', payload: null },
      { id: 'old-set', seriesId: 's1', date: day('2026-10-15'), action: 'SET', payload: null },
      { id: 'other-series', seriesId: 's2', date: day('2026-10-15'), action: 'CLEAR', payload: null },
    ])

    const out = await clearAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', scope: 'FROM', seriesId: 's1', reason: null },
      workerGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST', requestId: 'req1' })
    const call = db.availabilityEditRequest.updateMany.mock.calls[0][0]
    expect(call.where.id.in).toEqual(['old-clear', 'old-set', 'other-series'])
  })
})

describe('supersedeRequestsCoveredBy', () => {
  it('supersedes only requests whose whole target set is covered', async () => {
    db.availabilityEditRequest.findMany.mockResolvedValueOnce([
      { id: 'full', payload: { writeDates: ['2026-10-15', '2026-10-22'], removeDates: [] } },
      { id: 'partial', payload: { writeDates: ['2026-10-15', '2026-11-01'], removeDates: [] } },
      { id: 'empty', payload: { writeDates: [], removeDates: [] } },
    ])
    db.availabilityEditRequest.updateMany.mockResolvedValueOnce({ count: 1 })

    const count = await supersedeRequestsCoveredBy({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-15', '2026-10-22', '2026-10-29'],
      actorId: 'admin1',
    })

    expect(count).toBe(1)
    const call = db.availabilityEditRequest.updateMany.mock.calls[0][0]
    expect(call.where.id.in).toEqual(['full'])
    expect(call.data).toMatchObject({
      status: 'SUPERSEDED',
      reviewedById: 'admin1',
      reviewNote: 'CONFIRMED DECLARATION COVERS THIS REQUEST',
    })
  })
})

describe('saveAvailability lock rule', () => {
  it('locks a single-day admin override', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: null, scope: null, seriesId: null, reason: null, lockById: 'admin1', lockReason: null },
      adminGate,
    )
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('admin1')
  })

  it('does not lock a series admin override', async () => {
    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-15', raw: payload, repeat: { weeks: 3 }, scope: null, seriesId: null, reason: null, lockById: 'admin1', lockReason: null },
      adminGate,
    )
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeNull()
    expect(data.lockedById).toBeNull()
  })

  it('does not lock a FROM override even when it has one remaining occurrence', async () => {
    const fixture = [
      { date: day('2026-10-15'), seriesEndDate: day('2026-10-29') },
      { date: day('2026-10-22'), seriesEndDate: day('2026-10-29') },
      { date: day('2026-10-29'), seriesEndDate: day('2026-10-29') },
    ]
    db.staffAvailability.findMany.mockResolvedValueOnce(fixture)

    await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-10-29', raw: payload, repeat: null, scope: 'FROM', seriesId: 's1', reason: null, lockById: 'admin1', lockReason: null },
      adminGate,
    )

    // Exactly one date is written, but the scope is FROM — a series edit must
    // never stamp a lock.
    const writeCall = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(writeCall.where.date.in).toEqual([day('2026-10-29')])
    expect(writeCall.data.lockedAt).toBeNull()
    expect(writeCall.data.lockedById).toBeNull()
  })
})

describe('unlockAvailabilityDays', () => {
  it('unlocks only the selected row ids and returns sorted date keys', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { id: 'r1', date: day('2026-10-22') },
      { id: 'r2', date: day('2026-10-15') },
    ])

    const out = await unlockAvailabilityDays({
      staffId: 'st1',
      venueId: 'v1',
      ids: ['r1', 'r2'],
      actorId: 'admin1',
      reason: 'CHECKED',
    })

    expect(out).toEqual({ unlocked: ['2026-10-15', '2026-10-22'], count: 2 })
    const find = db.staffAvailability.findMany.mock.calls[0][0]
    expect(find.where).toMatchObject({
      staffId: 'st1',
      venueId: 'v1',
      deletedAt: null,
      lockedAt: { not: null },
    })
    expect(find.where.id.in).toEqual(['r1', 'r2'])

    const update = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(update.data).toEqual({ lockedAt: null, lockedById: null, lockedReason: null })
    expect(update.where.id.in).toEqual(['r1', 'r2'])

    // One UNLOCK event per unlocked day, in the same transaction.
    const events = db.availabilityLockEvent.createMany.mock.calls[0][0].data
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      venueId: 'v1',
      staffId: 'st1',
      action: 'UNLOCK',
      actorId: 'admin1',
      reason: 'CHECKED',
    })
  })

  it('unlocks by date keys when ids are omitted', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ id: 'r1', date: day('2026-10-15') }])

    const out = await unlockAvailabilityDays({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-15'],
      actorId: 'admin1',
    })

    expect(out).toEqual({ unlocked: ['2026-10-15'], count: 1 })
    const find = db.staffAvailability.findMany.mock.calls[0][0]
    expect(find.where.date.in).toEqual([day('2026-10-15')])
    expect(find.where.id).toBeUndefined()
  })

  it('ids take precedence when both ids and dates are supplied', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ id: 'r1', date: day('2026-10-15') }])

    await unlockAvailabilityDays({
      staffId: 'st1',
      venueId: 'v1',
      ids: ['r1'],
      dates: ['2026-10-22'],
      actorId: 'admin1',
    })

    const find = db.staffAvailability.findMany.mock.calls[0][0]
    expect(find.where.id.in).toEqual(['r1'])
    expect(find.where.date).toBeUndefined()
  })

  it('is a no-op when no row is still locked — and writes no event', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const out = await unlockAvailabilityDays({
      staffId: 'st1',
      venueId: 'v1',
      ids: ['r1'],
      actorId: 'admin1',
    })

    expect(out).toEqual({ unlocked: [], count: 0 })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
    expect(db.availabilityLockEvent.createMany).not.toHaveBeenCalled()
  })

  it('only matches the venue and staff scope, so another venue cannot be unlocked', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    await unlockAvailabilityDays({
      staffId: 'st1',
      venueId: 'v1',
      ids: ['other-venue-row'],
      actorId: 'admin1',
    })

    const find = db.staffAvailability.findMany.mock.calls[0][0]
    expect(find.where).toMatchObject({ staffId: 'st1', venueId: 'v1', lockedAt: { not: null } })
  })
})

describe('lock audit events (#264 PR 2)', () => {
  const lockPlan = (over: Partial<AvailabilityPlan> = {}): AvailabilityPlan => ({
    action: 'SET',
    anchor: '2026-10-15',
    scope: 'THIS',
    availability: payload,
    writeDates: ['2026-10-15'],
    removeDates: [],
    seriesId: null,
    syncSeriesId: null,
    seriesStartDate: null,
    seriesEndDate: null,
    syncSeriesEnd: false,
    takeoverSeriesIds: [],
    mergeSeriesIds: [],
    unlockDates: [],
    ...over,
  })

  it('executeSet records a LOCK event when it stamps a day lock', async () => {
    await executeSet('st1', 'v1', lockPlan(), 'APPROVED', { byId: 'admin1', reason: 'PHONE' })

    const events = db.availabilityLockEvent.createMany.mock.calls[0][0].data
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      venueId: 'v1',
      staffId: 'st1',
      action: 'LOCK',
      actorId: 'admin1',
      reason: 'PHONE',
    })
  })

  it('executeSet records an UNLOCK event for each confirmed unlock date', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ date: day('2026-10-15') }])

    await executeSet('st1', 'v1', lockPlan({ unlockDates: ['2026-10-15'] }), 'APPROVED', undefined, { actorId: 'admin1' })

    const events = db.availabilityLockEvent.createMany.mock.calls[0][0].data
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ action: 'UNLOCK', staffId: 'st1', venueId: 'v1', actorId: 'admin1' })
  })

  it('executeSet does not write a lock event when no lock is passed', async () => {
    await executeSet('st1', 'v1', lockPlan(), 'APPROVED')
    expect(db.availabilityLockEvent.createMany).not.toHaveBeenCalled()
  })
})

describe('leave processed marker (#270)', () => {
  const stamped = new Date('2026-10-16T00:00:00Z')
  const marked = (over: Record<string, unknown> = {}) => ({
    date: day('2026-10-15'),
    deletedAt: null,
    type: 'UNAVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: true,
    status: 'APPROVED',
    leaveProcessedAt: stamped,
    ...over,
  })
  const leavePlan = (over: Partial<AvailabilityPlan> = {}): AvailabilityPlan => ({
    action: 'SET',
    anchor: '2026-10-15',
    scope: 'THIS',
    availability: { isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: true, notes: null },
    writeDates: ['2026-10-15'],
    removeDates: [],
    seriesId: null,
    syncSeriesId: null,
    seriesStartDate: null,
    seriesEndDate: null,
    syncSeriesEnd: false,
    takeoverSeriesIds: [],
    mergeSeriesIds: [],
    unlockDates: [],
    ...over,
  })
  const markerClear = () => db.staffAvailability.updateMany.mock.calls
    .map((c) => c[0] as { data?: Record<string, unknown>; where?: Record<string, unknown> })
    .find((c) => c.data && 'leaveProcessedById' in c.data)

  it('keeps the marker when a write leaves the leave unchanged', async () => {
    db.staffAvailability.findMany.mockResolvedValue([marked()])

    await executeSet('st1', 'v1', leavePlan(), 'APPROVED')

    // The normal write still lands, but nothing clears the processed marker.
    expect(db.staffAvailability.updateMany).toHaveBeenCalled()
    expect(markerClear()).toBeUndefined()
  })

  it('clears the marker when the leave content changes', async () => {
    db.staffAvailability.findMany.mockResolvedValue([marked()])
    const changed = leavePlan({
      availability: { isAllDay: false, type: 'UNAVAILABLE', windows: [{ type: 'UNAVAILABLE', startTime: '00:00', endTime: '12:00' }], timeOff: true, notes: null },
    })

    await executeSet('st1', 'v1', changed, 'APPROVED')

    const clear = markerClear()
    expect(clear).toBeDefined()
    expect(clear!.data).toEqual({ leaveProcessedAt: null, leaveProcessedById: null, leaveProcessedNote: null })
    expect(clear!.where).toMatchObject({ staffId: 'st1', leaveProcessedAt: { not: null } })
    expect((clear!.where as { date: { in: Date[] } }).date.in).toEqual([day('2026-10-15')])
  })

  it('clears the marker when time off is removed', async () => {
    db.staffAvailability.findMany.mockResolvedValue([marked()])

    await executeSet('st1', 'v1', leavePlan({
      availability: { isAllDay: true, type: 'UNAVAILABLE', windows: [], timeOff: false, notes: null },
    }), 'APPROVED')

    expect(markerClear()).toBeDefined()
  })

  it('clears the marker when a soft-deleted day is revived', async () => {
    db.staffAvailability.findMany.mockResolvedValue([
      marked({ deletedAt: new Date('2026-10-20T00:00:00Z') }),
    ])

    await executeSet('st1', 'v1', leavePlan(), 'APPROVED')

    expect(markerClear()).toBeDefined()
  })

  it('a brand-new day is created without a marker and never stamped by the write', async () => {
    db.staffAvailability.findMany.mockResolvedValue([])

    await executeSet('st1', 'v1', leavePlan(), 'APPROVED')

    expect(markerClear()).toBeUndefined()
    const write = db.staffAvailability.updateMany.mock.calls[0][0] as { data: Record<string, unknown> }
    expect('leaveProcessedAt' in write.data).toBe(false)
    const created = db.staffAvailability.createMany.mock.calls[0][0] as { data: Record<string, unknown>[] }
    expect('leaveProcessedAt' in created.data[0]).toBe(false)
  })

  it('a mixed series write clears only the dates whose leave changed', async () => {
    // Same payload for both days; 16-10 already matches it, 15-10 does not.
    db.staffAvailability.findMany.mockResolvedValue([
      marked({ date: day('2026-10-15'), timeOff: false }),
      marked({ date: day('2026-10-16') }),
    ])
    const seriesPlan = leavePlan({
      scope: 'ALL',
      seriesId: 's1',
      writeDates: ['2026-10-15', '2026-10-16'],
    })

    await executeSet('st1', 'v1', seriesPlan, 'APPROVED')

    const clear = markerClear()
    expect(clear).toBeDefined()
    expect((clear!.where as { date: { in: Date[] } }).date.in).toEqual([day('2026-10-15')])
  })

  it('a lock-on-save write keeps the marker — only the lock changes', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([]) // lockedDatesAmong: the day is not locked
      .mockResolvedValueOnce([marked()]) // executeSet reads the current day

    const out = await saveAvailability(
      {
        staffId: 'st1',
        venueId: 'v1',
        dateKey: '2026-10-15',
        raw: { isAllDay: true, type: 'UNAVAILABLE', timeOff: true },
        repeat: null,
        scope: null,
        seriesId: null,
        reason: null,
        lockById: 'admin1',
        lockReason: 'ANNUAL LEAVE APPROVED',
      },
      adminGate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    const write = db.staffAvailability.updateMany.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(write.data.lockedAt).toBeInstanceOf(Date)
    expect(write.data.lockedById).toBe('admin1')
    expect(markerClear()).toBeUndefined()
  })

  it('mapAvailabilityEntry carries the marker fields', () => {
    const entry = mapAvailabilityEntry({
      id: 'r1',
      staffId: 'st1',
      venueId: 'v1',
      date: day('2026-10-15'),
      type: 'UNAVAILABLE',
      isAllDay: true,
      startTime: null,
      endTime: null,
      segments: null,
      status: 'APPROVED',
      timeOff: true,
      notes: null,
      reason: null,
      reviewNote: null,
      seriesId: null,
      seriesEndDate: null,
      lockedAt: null,
      lockedById: null,
      lockedReason: null,
      declinedAt: null,
      leaveProcessedAt: stamped,
      leaveProcessedById: 'u1',
      leaveProcessedNote: 'PAY RUN 44',
    })

    expect(entry.leaveProcessedAt).toBe('2026-10-16T00:00:00.000Z')
    expect(entry.leaveProcessedById).toBe('u1')
    expect(entry.leaveProcessedNote).toBe('PAY RUN 44')
  })
})

describe('overlapping series + take-over (#264)', () => {
  // These fixtures live in Jan 2026, before the shared gate's "today".
  const earlyGate = { todayKey: '2025-12-01', lockDays: 0, bypass: false }
  const earlyAdminGate = { ...earlyGate, bypass: true, canMerge: true }

  beforeEach(() => {
    // Isolate the once-queues: a failing/early-returning test must not leak a
    // queued findMany result into the next one.
    db.staffAvailability.findMany.mockReset()
    db.staffAvailability.findMany.mockResolvedValue([])
    db.staffAvailability.updateMany.mockReset()
    db.staffAvailability.updateMany.mockResolvedValue({ count: 0 })
    db.availabilityEditRequest.create.mockReset()
    db.availabilityEditRequest.create.mockResolvedValue({ id: 'req1' })
  })

  const planFixture = (over: Partial<AvailabilityPlan> = {}): AvailabilityPlan => ({
    action: 'SET',
    anchor: '2026-01-08',
    scope: 'FROM',
    availability: payload,
    writeDates: ['2026-01-15'],
    removeDates: [],
    seriesId: 'a',
    syncSeriesId: null,
    seriesStartDate: '2026-01-01',
    seriesEndDate: null,
    syncSeriesEnd: false,
    takeoverSeriesIds: [],
    mergeSeriesIds: [],
    unlockDates: [],
    ...over,
  })

  const target = (
    date: string,
    seriesId: string | null,
    over: Record<string, unknown> = {},
  ) => ({
    date: day(date),
    seriesId,
    seriesStartDate: null,
    seriesEndDate: null,
    lockedAt: null,
    ...over,
  })

  it('a FROM/no-end edit writes every weekly date, not only the tagged rows', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: null, seriesEndDate: null }])
      .mockResolvedValueOnce([])

    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-01-08', payload, repeat: null, scope: 'FROM', seriesId: 'a' },
      earlyGate,
    )

    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toHaveLength(SERIES_HORIZON_WEEKS)
    expect(out.plan.writeDates.slice(0, 3)).toEqual(['2026-01-08', '2026-01-15', '2026-01-22'])
    expect(out.plan.seriesStartDate).toBe('2026-01-08')
    expect(out.plan.seriesEndDate).toBeNull()
  })

  it('ALL expands from the stored series start even when the early rows were taken', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([
        { date: day('2026-02-05'), seriesStartDate: day('2026-01-01'), seriesEndDate: null },
        { date: day('2026-02-12'), seriesStartDate: day('2026-01-01'), seriesEndDate: null },
      ])
      .mockResolvedValueOnce([])

    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-02-05', payload, repeat: null, scope: 'ALL', seriesId: 'a' },
      earlyGate,
    )

    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates[0]).toBe('2026-01-01')
    expect(out.plan.writeDates).toHaveLength(SERIES_HORIZON_WEEKS)
    expect(out.plan.seriesStartDate).toBe('2026-01-01')
  })

  it('reports another series inside the expanded range and takes it over only on confirmation', async () => {
    const aRows = [
      { date: day('2026-01-08'), seriesStartDate: day('2026-01-01'), seriesEndDate: null },
    ]
    db.staffAvailability.findMany
      .mockResolvedValueOnce(aRows)
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-22', 'b'),
        target('2026-01-29', 'b'),
      ])
      .mockResolvedValueOnce([
        target('2026-01-22', 'b', { seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesEndDate: day('2026-02-05') }),
      ])

    const first = await saveAvailability(
      { staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'FROM', seriesId: 'a', reason: null },
      earlyAdminGate,
    )
    expect(first).toMatchObject({ mode: 'CONFLICT', needs: 'OVERLAP' })
    if (!('mode' in first) || first.mode !== 'CONFLICT') throw new Error('expected a conflict')
    expect(first.conflicts).toHaveLength(1)
    expect(first.conflicts[0]).toMatchObject({ seriesId: 'b', dates: ['2026-01-22', '2026-01-29'] })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()

    // Confirmed: the same plan proceeds and re-tags / re-pins series b.
    db.staffAvailability.findMany
      .mockResolvedValueOnce(aRows)
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-22', 'b'),
        target('2026-01-29', 'b'),
      ])
      .mockResolvedValueOnce([
        target('2026-01-22', 'b', { seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([]) // executeSet: rows before the write
      .mockResolvedValueOnce([
        { date: day('2026-01-15') },
        { date: day('2026-02-05') },
      ]) // re-pin of the taken-over series

    const second = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'FROM', seriesId: 'a', reason: null,
        confirmOverlap: true, overlapAction: 'KEEP_BOTH',
      },
      earlyAdminGate,
    )
    expect(second).toMatchObject({ mode: 'SAVED' })
    if (!('mode' in second) || second.mode !== 'SAVED') throw new Error('expected saved')
    expect(second.plan.takeoverSeriesIds).toEqual(['b'])
    const repin = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as { where?: Record<string, unknown>; data?: Record<string, unknown> })
      .find((c) => c.where?.seriesId === 'b')
    expect(repin?.data).toMatchObject({
      seriesStartDate: day('2026-01-15'),
      seriesEndDate: day('2026-02-05'),
    })
  })

  it('takes over a detached standalone day after confirmation', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-01-22') }])
      .mockResolvedValueOnce([target('2026-01-15', null)])

    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-01-08', payload, repeat: null, scope: 'ALL', seriesId: 'a' },
      earlyGate,
    )

    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.conflicts).toEqual([])
    expect(out.takeoverDates).toEqual(['2026-01-15'])
    expect(out.plan.writeDates).toEqual(['2026-01-08', '2026-01-15', '2026-01-22'])
  })

  it('a MERGE expands the write to the union of both ranges and closes the absorbed series', async () => {
    const aRows = [{ date: day('2026-01-15'), seriesStartDate: day('2026-01-15'), seriesEndDate: day('2026-01-29') }]
    db.staffAvailability.findMany
      .mockResolvedValueOnce(aRows)
      .mockResolvedValueOnce([
        target('2026-01-15', 'a', { seriesStartDate: day('2026-01-15'), seriesEndDate: day('2026-01-29') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-08', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-15', 'a', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-08', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-15', raw: payload, repeat: null, scope: 'ALL', seriesId: 'a', reason: null,
        confirmOverlap: true, overlapAction: 'MERGE',
      },
      earlyAdminGate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    if (!('mode' in out) || out.mode !== 'SAVED') throw new Error('expected saved')
    expect(out.plan.writeDates).toEqual(['2026-01-08', '2026-01-15', '2026-01-22', '2026-01-29', '2026-02-05'])
    expect(out.plan.seriesStartDate).toBe('2026-01-08')
    expect(out.plan.seriesEndDate).toBe('2026-02-05')
    expect(out.plan.mergeSeriesIds).toEqual(['b'])

    const absorbed = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as { where?: Record<string, unknown>; data?: Record<string, unknown> })
      .find((c) => c.where?.seriesId === 'b')
    expect(absorbed?.data).toMatchObject({ seriesId: 'a', seriesEndDate: day('2026-02-05') })
  })

  it('does not take over a standalone day on a different weekday (#264)', async () => {
    // A Thursday series; the detached one-off is a Tuesday inside the range.
    db.staffAvailability.findMany
      .mockResolvedValueOnce([
        { date: day('2026-01-01'), seriesStartDate: day('2026-01-01'), seriesEndDate: day('2026-01-22') },
      ])
      .mockResolvedValueOnce([target('2026-01-06', null)])

    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-01-01', payload, repeat: null, scope: 'ALL', seriesId: 'a' },
      earlyGate,
    )

    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.takeoverDates).toEqual([])
    expect(out.plan.writeDates).toEqual(['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-22'])
    expect(out.plan.writeDates).not.toContain('2026-01-06')
  })

  it('a MERGE on a FROM edit applies the payload to the whole union, including before the anchor', async () => {
    const aRows = [{ date: day('2026-01-15'), seriesStartDate: day('2026-01-15'), seriesEndDate: day('2026-01-29') }]
    db.staffAvailability.findMany
      .mockResolvedValueOnce(aRows)
      .mockResolvedValueOnce([
        target('2026-01-15', 'a', { seriesStartDate: day('2026-01-15'), seriesEndDate: day('2026-01-29') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-08', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-08', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-15', 'a', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])
      .mockResolvedValueOnce([
        target('2026-01-08', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-22', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-01-29', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
        target('2026-02-05', 'b', { seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-02-05') }),
      ])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-15', raw: payload, repeat: null, scope: 'FROM', seriesId: 'a', reason: null,
        confirmOverlap: true, overlapAction: 'MERGE',
      },
      earlyAdminGate,
    )

    expect(out).toMatchObject({ mode: 'SAVED' })
    if (!('mode' in out) || out.mode !== 'SAVED') throw new Error('expected saved')
    // The merged range starts at the absorbed series' earlier start, and the
    // edited availability is written there too — a FROM anchor does not narrow
    // a MERGE.
    expect(out.plan.writeDates).toEqual(['2026-01-08', '2026-01-15', '2026-01-22', '2026-01-29', '2026-02-05'])
    expect(out.plan.seriesStartDate).toBe('2026-01-08')
    expect(out.plan.seriesEndDate).toBe('2026-02-05')
    expect(out.plan.mergeSeriesIds).toEqual(['b'])
  })

  it('keeps the declared start after a shrink that follows a takeover, so ALL can still expand from it', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([]) // executeSet: rows before the write
      .mockResolvedValueOnce([
        { date: day('2026-02-05'), seriesStartDate: day('2026-01-01') },
        { date: day('2026-02-12'), seriesStartDate: day('2026-01-01') },
      ]) // applyRemovals: remaining rows start later than the declaration

    await executeSet(
      'st1',
      'v1',
      planFixture({
        seriesStartDate: '2026-01-01',
        seriesEndDate: '2026-02-12',
        writeDates: ['2026-02-12'],
        removeDates: ['2026-01-15', '2026-01-22', '2026-01-29'],
        syncSeriesEnd: true,
      }),
      'APPROVED',
    )

    const repin = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as { data?: Record<string, unknown> })
      .find((c) => c.data && 'seriesStartDate' in c.data)
    // The first remaining row is 02-05, but the declared start must not drift
    // forward.
    expect(repin?.data).toMatchObject({
      seriesStartDate: day('2026-01-01'),
      seriesEndDate: day('2026-02-12'),
    })

    // A later ALL edit can still expand from the declared start.
    db.staffAvailability.findMany
      .mockResolvedValueOnce([
        { date: day('2026-02-05'), seriesStartDate: day('2026-01-01'), seriesEndDate: day('2026-02-12') },
        { date: day('2026-02-12'), seriesStartDate: day('2026-01-01'), seriesEndDate: day('2026-02-12') },
      ])
      .mockResolvedValueOnce([])

    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-02-05', payload, repeat: null, scope: 'ALL', seriesId: 'a' },
      earlyGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates[0]).toBe('2026-01-01')
  })

  it('closes a fully consumed taken-over series (no remaining rows, no update)', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([]) // executeSet: rows before the write
      .mockResolvedValueOnce([]) // re-pin of series b: fully consumed

    await executeSet('st1', 'v1', planFixture({ takeoverSeriesIds: ['b'] }), 'APPROVED')

    const updates = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as { where?: Record<string, unknown> })
    expect(updates.filter((c) => c.where?.seriesId === 'b')).toHaveLength(0)
    // The edited series' write still landed.
    expect(updates.some((c) => c.where?.date !== undefined)).toBe(true)
  })

  it('a THIS edit still detaches a single day', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: day('2026-01-01'), seriesStartDate: day('2026-01-01'), seriesEndDate: day('2026-01-15') },
      { date: day('2026-01-08'), seriesStartDate: day('2026-01-01'), seriesEndDate: day('2026-01-15') },
    ])
    const out = await planSet(
      { staffId: 'st1', dateKey: '2026-01-08', payload, repeat: null, scope: 'THIS', seriesId: 'a' },
      earlyGate,
    )
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.plan.writeDates).toEqual(['2026-01-08'])
    expect(out.plan.seriesId).toBeNull()
    expect(out.plan.syncSeriesId).toBe('a')
  })

  it('a worker request carries the takeover ids for apply-time re-pinning', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: day('2026-01-01'), seriesEndDate: null }])
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-15', 'b'),
      ])
      .mockResolvedValueOnce([target('2026-01-15', 'b', { seriesEndDate: day('2026-01-29') })])
      // current rows: the shared day is APPROVED + UNAVAILABLE → edit request
      .mockResolvedValueOnce([{
        date: day('2026-01-15'), type: 'UNAVAILABLE', isAllDay: true,
        startTime: null, endTime: null, segments: null, timeOff: false, status: 'APPROVED', lockedAt: null,
      }])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'FROM', seriesId: 'a', reason: null,
        confirmOverlap: true, overlapAction: 'KEEP_BOTH',
      },
      earlyGate,
    )

    expect(out).toMatchObject({ mode: 'REQUEST' })
    const stored = db.availabilityEditRequest.create.mock.calls[0][0].data.payload
    expect(stored.takeoverSeriesIds).toEqual(['b'])
    expect(stored.seriesStartDate).toBe('2026-01-01')
  })

  it('applyEditRequest re-pins the series a stored plan took over', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValue({
      id: 'req1',
      staffId: 'st1',
      venueId: 'v1',
      scope: 'FROM',
      date: day('2026-01-08'),
      seriesId: 'a',
      action: 'SET',
      payload: planFixture({ writeDates: ['2026-01-15'], takeoverSeriesIds: ['b'] }),
      reason: null,
      status: 'PENDING',
      reviewNote: null,
      createdAt: new Date(),
      deletedAt: null,
    })
    db.staffAvailability.findMany
      .mockResolvedValueOnce([]) // lockedDatesAmong
      .mockResolvedValueOnce([]) // executeSet: rows before the write
      .mockResolvedValueOnce([{ date: day('2026-01-22') }]) // re-pin series b

    const result = await applyEditRequest('req1', 'admin1', null, { todayKey: '2026-01-01' })

    expect(result).toMatchObject({ applied: true })
    const repin = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as { where?: Record<string, unknown>; data?: Record<string, unknown> })
      .find((c) => c.where?.seriesId === 'b')
    expect(repin?.data).toMatchObject({
      seriesStartDate: day('2026-01-22'),
      seriesEndDate: day('2026-01-22'),
    })
  })

  it('clears only the listed day locks inside the write transaction', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-15') }]) // the locked row
      .mockResolvedValueOnce([]) // executeSet: rows before the write
    await executeSet('st1', 'v1', planFixture({ unlockDates: ['2026-01-15'] }), 'APPROVED')
    const unlock = db.staffAvailability.updateMany.mock.calls
      .map((c) => c[0] as {
        where?: { date?: { in?: unknown } }
        data?: Record<string, unknown>
      })
      .find((c) => c.data && 'lockedById' in c.data)
    expect(unlock?.where?.date?.in).toEqual([day('2026-01-15')])
    expect(unlock?.data).toMatchObject({ lockedAt: null, lockedById: null, lockedReason: null })
  })

  it('unlockOnly clears exactly the listed locks and writes no availability', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-01-22') }])
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-15', 'a', { lockedAt: new Date() }),
        target('2026-01-22', 'a'),
      ])
      .mockResolvedValueOnce([{ id: 'r15', date: day('2026-01-15') }]) // unlock helper

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'ALL', seriesId: 'a', reason: null,
        unlockOnly: true, confirmUnlock: true, actorId: 'admin1',
      },
      earlyAdminGate,
    )

    expect(out).toMatchObject({ mode: 'UNLOCKED', unlocked: ['2026-01-15'] })
    expect(db.staffAvailability.updateMany).toHaveBeenCalledTimes(1)
    const unlock = db.staffAvailability.updateMany.mock.calls[0][0] as {
      where?: { id?: { in?: unknown } }
      data?: Record<string, unknown>
    }
    expect(unlock.where?.id?.in).toEqual(['r15'])
    expect(unlock.data).toMatchObject({ lockedAt: null })
    // The unlock is a recorded action, not a silent column clear.
    const events = db.availabilityLockEvent.createMany.mock.calls[0][0].data
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ action: 'UNLOCK', actorId: 'admin1' })
  })

  it('unlockOnly without confirmUnlock returns the 409 conflict shape and clears nothing', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-01-22') }])
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-15', 'a', { lockedAt: new Date() }),
        target('2026-01-22', 'a'),
      ])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'ALL', seriesId: 'a', reason: null,
        unlockOnly: true,
      },
      earlyAdminGate,
    )

    expect(out).toMatchObject({ mode: 'CONFLICT', needs: 'LOCKED', locked: ['2026-01-15'] })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })

  it('unlockOnly with nothing locked is a no-op, never an UNLOCKED result', async () => {
    db.staffAvailability.findMany
      .mockResolvedValueOnce([{ date: day('2026-01-08'), seriesStartDate: day('2026-01-08'), seriesEndDate: day('2026-01-22') }])
      .mockResolvedValueOnce([
        target('2026-01-08', 'a'),
        target('2026-01-15', 'a'),
        target('2026-01-22', 'a'),
      ])

    const out = await saveAvailability(
      {
        staffId: 'st1', venueId: 'v1', dateKey: '2026-01-08', raw: payload, repeat: null, scope: 'ALL', seriesId: 'a', reason: null,
        unlockOnly: true, confirmUnlock: true,
      },
      earlyAdminGate,
    )

    expect(out).toMatchObject({ mode: 'UNCHANGED' })
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })
})
