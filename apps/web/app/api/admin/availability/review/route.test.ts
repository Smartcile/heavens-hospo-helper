import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, cancelPendingAvailability, recordAvailabilityLockEvents, supersedeRequestsCoveredBy, mirrorAvailabilityCommentNotes } = vi.hoisted(() => ({
  db: {
    staffAvailability: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    availabilityComment: {
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  cancelPendingAvailability: vi.fn(),
  recordAvailabilityLockEvents: vi.fn(),
  supersedeRequestsCoveredBy: vi.fn(),
  mirrorAvailabilityCommentNotes: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId  }
})
vi.mock('@hospo-ops/db', () => ({ prisma: db, Prisma: { DbNull: null } }))
vi.mock('@/lib/availability.server', () => ({ cancelPendingAvailability, recordAvailabilityLockEvents, supersedeRequestsCoveredBy }))
vi.mock('@/lib/availability-comments.server', () => ({ mirrorAvailabilityCommentNotes }))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue('v1')
  db.staffAvailability.updateMany.mockResolvedValue({ count: 2 })
  db.staffAvailability.findMany.mockResolvedValue([])
  db.availabilityComment.create.mockResolvedValue({ id: 'c1' })
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db))
  supersedeRequestsCoveredBy.mockResolvedValue(0)
  recordAvailabilityLockEvents.mockResolvedValue(undefined)
})

describe('POST /api/admin/availability/review NOTE', () => {
  it('updates the review note across the given ids without changing status', async () => {
    const res = await POST(req({
      action: 'NOTE',
      ids: ['a1', 'a2'],
      reviewNote: '  CHECKED BY PHONE  ',
    }))

    expect(res.status).toBe(200)
    const call = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ id: { in: ['a1', 'a2'] }, venueId: 'v1', deletedAt: null })
    // Only the note — never status, lock, availability or series membership.
    expect(call.data).toEqual({ reviewNote: 'CHECKED BY PHONE' })
    expect(await res.json()).toEqual({ updated: 2 })
  })

  it('updates a whole series declaration by seriesId + staffId', async () => {
    await POST(req({
      action: 'NOTE',
      seriesId: 's1',
      staffId: 'st1',
      reviewNote: 'CALLED THE VENUE',
    }))

    const call = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ seriesId: 's1', staffId: 'st1', venueId: 'v1', deletedAt: null })
    expect(call.data).toEqual({ reviewNote: 'CALLED THE VENUE' })
  })

  it('clears the note when the value is blank', async () => {
    await POST(req({ action: 'NOTE', ids: ['a1'], reviewNote: '   ' }))

    expect(db.staffAvailability.updateMany.mock.calls[0][0].data).toEqual({ reviewNote: null })
  })

  it('still rejects an unknown action', async () => {
    const res = await POST(req({ action: 'NOPE', ids: ['a1'] }))

    expect(res.status).toBe(400)
    expect(db.staffAvailability.updateMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/availability/review APPROVE lock rule', () => {
  it('locks a single-day declaration', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ staffId: 'st1', date: new Date('2026-10-20T00:00:00Z') }])

    const res = await POST(req({ action: 'APPROVE', ids: ['a1'] }))

    expect(res.status).toBe(200)
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('u1')
    // An approval is the new truth: the captured previous state and the
    // "was declined" marker never survive it.
    expect(data.previousState).toBeNull()
    expect(data.declinedAt).toBeNull()
    expect(supersedeRequestsCoveredBy).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-20'],
      actorId: 'u1',
    })
    // The auto-lock is a real lock action: one LOCK event for the confirmed day.
    expect(recordAvailabilityLockEvents).toHaveBeenCalledWith(
      [expect.objectContaining({ venueId: 'v1', staffId: 'st1', date: '2026-10-20', action: 'LOCK', actorId: 'u1' })],
      expect.anything(),
    )
  })

  it('does not lock a multi-day selection', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    await POST(req({ action: 'APPROVE', ids: ['a1', 'a2'] }))

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data).not.toHaveProperty('lockedAt')
    expect(data).not.toHaveProperty('lockedById')
    expect(recordAvailabilityLockEvents).not.toHaveBeenCalled()
  })

  it('does not write a lock event when no pending row was approved', async () => {
    db.staffAvailability.updateMany.mockResolvedValueOnce({ count: 0 })
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const res = await POST(req({ action: 'APPROVE', ids: ['a1'] }))

    expect(res.status).toBe(200)
    expect(recordAvailabilityLockEvents).not.toHaveBeenCalled()
  })

  it('rolls the approval back (rejects) when the LOCK event cannot be written', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ staffId: 'st1', date: new Date('2026-10-20T00:00:00Z') }])
    recordAvailabilityLockEvents.mockRejectedValueOnce(new Error('event write failed'))

    await expect(POST(req({ action: 'APPROVE', ids: ['a1'] }))).rejects.toThrow('event write failed')
    expect(db.$transaction).toHaveBeenCalledTimes(1)
  })

  it('does not lock a series approval', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{ staffId: 'st1', date: new Date('2026-10-20T00:00:00Z') }])

    await POST(req({ action: 'APPROVE', seriesId: 's1', staffId: 'st1' }))

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data).not.toHaveProperty('lockedAt')
    expect(supersedeRequestsCoveredBy).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-20'],
      actorId: 'u1',
    })
  })

  it('never locks on a decline and does not supersede', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([{
      id: 'a1', staffId: 'st1', date: new Date('2026-12-04T00:00:00Z'), seriesId: null, previousState: null,
    }])

    await POST(req({ action: 'DECLINE', ids: ['a1'] }))

    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.status).toBe('DECLINED')
    expect(data).not.toHaveProperty('lockedAt')
    expect(supersedeRequestsCoveredBy).not.toHaveBeenCalled()
  })

  it('only supersedes on APPROVED dates, never a DECLINED occurrence in the series', async () => {
    // The series has an APPROVED day and a DECLINED day. The confirmed query
    // asks for APPROVED rows only, so the declined date cannot cover a request.
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { staffId: 'st1', date: new Date('2026-10-15T00:00:00Z') },
    ])
    supersedeRequestsCoveredBy.mockResolvedValue(2)

    const res = await POST(req({ action: 'APPROVE', seriesId: 's1', staffId: 'st1' }))

    expect(db.staffAvailability.findMany.mock.calls[0][0].where).toMatchObject({ status: 'APPROVED' })
    expect(supersedeRequestsCoveredBy).toHaveBeenCalledTimes(1)
    expect(supersedeRequestsCoveredBy).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-15'],
      actorId: 'u1',
    })
    expect(await res.json()).toEqual({ updated: 2, superseded: 2 })
  })
})

describe('POST /api/admin/availability/review DECLINE restore (#250)', () => {
  const snapshot = (over: Record<string, unknown> = {}) => ({
    status: 'APPROVED', type: 'AVAILABLE', isAllDay: true, windows: [], timeOff: false, ...over,
  })
  const pendingRow = (over: Record<string, unknown> = {}) => ({
    id: 'a1',
    staffId: 'st1',
    date: new Date('2026-12-04T00:00:00Z'),
    seriesId: null,
    previousState: snapshot(),
    type: 'AVAILABLE',
    isAllDay: true,
    startTime: null,
    endTime: null,
    segments: null,
    timeOff: false,
    ...over,
  })

  it('restores the captured APPROVED state, stamps declinedAt and writes a SYSTEM comment', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([pendingRow()])

    const res = await POST(req({ action: 'DECLINE', ids: ['a1'], reviewNote: 'NO COVER' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ updated: 1, superseded: 0, reverted: ['2026-12-04'] })
    // Only PENDING rows are loaded, and every per-row write re-checks the venue,
    // PENDING status and soft delete so a cancelled/resolved row is never
    // resurrected and two managers cannot double-restore the declaration.
    expect(db.staffAvailability.findMany.mock.calls[0][0].where).toMatchObject({
      id: { in: ['a1'] }, venueId: 'v1', deletedAt: null, status: 'PENDING',
    })
    const call = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ id: 'a1', venueId: 'v1', status: 'PENDING', deletedAt: null })
    expect(call.data).toMatchObject({
      type: 'AVAILABLE',
      isAllDay: true,
      timeOff: false,
      status: 'APPROVED',
      reviewedById: 'u1',
      reviewNote: 'NO COVER',
      previousState: null,
    })
    expect(call.data.declinedAt).toBeInstanceOf(Date)
    expect(call.data.startTime).toBeNull()
    expect(call.data.endTime).toBeNull()
    // A restore only touches the availability fields, the status and the audit/
    // marker columns — never the lock, series membership, notes or worker note.
    for (const key of ['lockedAt', 'lockedById', 'lockedReason', 'seriesId', 'seriesEndDate', 'notes', 'reason']) {
      expect(call.data).not.toHaveProperty(key)
    }
    expect(supersedeRequestsCoveredBy).not.toHaveBeenCalled()

    expect(db.availabilityComment.create).toHaveBeenCalledTimes(1)
    const comment = db.availabilityComment.create.mock.calls[0][0].data
    expect(comment).toMatchObject({
      venueId: 'v1',
      staffId: 'st1',
      date: new Date('2026-12-04T00:00:00Z'),
      source: 'SYSTEM',
    })
    expect(comment.body).toContain('DECLINED 04-12-2026')
    expect(comment.body).toContain('REQUESTED ALL DAY AVAILABLE, REVERTED TO ALL DAY AVAILABLE')
    expect(comment.body).toContain('NO COVER')
    expect(mirrorAvailabilityCommentNotes).toHaveBeenCalledWith('st1', '2026-12-04')
  })

  it('restores a windowed day to its captured windows and records what was declined', async () => {
    const windows = [
      { type: 'UNAVAILABLE', startTime: '00:00', endTime: '09:00' },
      { type: 'AVAILABLE', startTime: '09:00', endTime: '17:00' },
      { type: 'UNAVAILABLE', startTime: '17:00', endTime: '24:00' },
    ]
    db.staffAvailability.findMany.mockResolvedValueOnce([
      pendingRow({
        type: 'AVAILABLE',
        isAllDay: false,
        segments: [{ type: 'AVAILABLE', startTime: '09:00', endTime: '17:00' }],
        previousState: snapshot({ isAllDay: false, type: 'UNAVAILABLE', windows }),
      }),
    ])

    const res = await POST(req({ action: 'DECLINE', ids: ['a1'] }))

    expect(await res.json()).toEqual({ updated: 1, superseded: 0, reverted: ['2026-12-04'] })
    const data = db.staffAvailability.updateMany.mock.calls[0][0].data
    expect(data.isAllDay).toBe(false)
    expect(data.type).toBe('UNAVAILABLE')
    expect(data.segments).toEqual(windows)
    const comment = db.availabilityComment.create.mock.calls[0][0].data
    expect(comment.body).toContain('REQUESTED AVAILABLE 09:00–17:00')
    expect(comment.body).toContain('REVERTED TO UNAVAILABLE 00:00–09:00 +2')
  })

  it('keeps the declined proposal on a day with no previous state', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([pendingRow({ previousState: null })])

    const res = await POST(req({ action: 'DECLINE', ids: ['a1'] }))

    expect(await res.json()).toEqual({ updated: 1, superseded: 0, reverted: [] })
    const call = db.staffAvailability.updateMany.mock.calls[0][0]
    expect(call.where).toEqual({ id: 'a1', venueId: 'v1', status: 'PENDING', deletedAt: null })
    expect(call.data.status).toBe('DECLINED')
    expect(call.data.declinedAt).toBeInstanceOf(Date)
    expect(call.data.previousState).toBeNull()
    // The proposal stays visible; only a revert earns a SYSTEM comment.
    expect(db.availabilityComment.create).not.toHaveBeenCalled()
    expect(mirrorAvailabilityCommentNotes).not.toHaveBeenCalled()
  })

  it('handles a mixed snapshot / no-snapshot selection', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      pendingRow(),
      pendingRow({ id: 'a2', date: new Date('2026-12-05T00:00:00Z'), previousState: null }),
    ])
    db.staffAvailability.updateMany.mockResolvedValue({ count: 1 })

    const res = await POST(req({ action: 'DECLINE', ids: ['a1', 'a2'] }))

    expect(await res.json()).toEqual({ updated: 2, superseded: 0, reverted: ['2026-12-04'] })
    expect(db.staffAvailability.updateMany.mock.calls.map((c) => c[0].data.status))
      .toEqual(['APPROVED', 'DECLINED'])
    expect(db.availabilityComment.create).toHaveBeenCalledTimes(1)
  })

  it('does not resurrect a row soft-deleted or resolved between the read and the write', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([pendingRow()])
    // The row was cancelled / resolved after the read: the guarded write matches
    // nothing, so the row is not restored and no comment is written.
    db.staffAvailability.updateMany.mockResolvedValue({ count: 0 })

    const res = await POST(req({ action: 'DECLINE', ids: ['a1'] }))

    expect(await res.json()).toEqual({ updated: 0, superseded: 0, reverted: [] })
    expect(db.staffAvailability.updateMany.mock.calls[0][0].where).toEqual({
      id: 'a1', venueId: 'v1', status: 'PENDING', deletedAt: null,
    })
    expect(db.availabilityComment.create).not.toHaveBeenCalled()
    expect(mirrorAvailabilityCommentNotes).not.toHaveBeenCalled()
  })

  it('restores every pending occurrence of a series decline', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      pendingRow(),
      pendingRow({ id: 'a2', date: new Date('2026-12-11T00:00:00Z') }),
    ])

    const res = await POST(req({ action: 'DECLINE', seriesId: 's1', staffId: 'st1' }))

    expect(db.staffAvailability.findMany.mock.calls[0][0].where).toEqual({
      seriesId: 's1', staffId: 'st1', venueId: 'v1', deletedAt: null, status: 'PENDING',
    })
    expect(await res.json()).toEqual({ updated: 2, superseded: 0, reverted: ['2026-12-04', '2026-12-11'] })
    expect(db.staffAvailability.updateMany).toHaveBeenCalledTimes(2)
    expect(db.staffAvailability.updateMany.mock.calls.every((c) =>
      c[0].where.venueId === 'v1' && c[0].where.status === 'PENDING' && c[0].where.deletedAt === null,
    )).toBe(true)
    expect(db.availabilityComment.create).toHaveBeenCalledTimes(2)
  })
})

describe('POST /api/admin/availability/review DELETE', () => {
  it('cancels the declaration with the manager stamped as the actor', async () => {
    cancelPendingAvailability.mockResolvedValue(2)

    const res = await POST(req({ action: 'DELETE', ids: ['a1', 'a2'] }))

    expect(await res.json()).toEqual({ deleted: 2 })
    expect(cancelPendingAvailability).toHaveBeenCalledWith({
      venueId: 'v1',
      ids: ['a1', 'a2'],
      staffId: null,
      seriesId: null,
      actorId: 'u1',
    })
  })
})
