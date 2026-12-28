import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, recordAvailabilityLockEvents } = vi.hoisted(() => ({
  db: {
    staff: { findUnique: vi.fn(), findFirst: vi.fn() },
    staffAvailability: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    availabilityComment: {
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  recordAvailabilityLockEvents: vi.fn(),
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
vi.mock('@/lib/availability.server', () => ({ recordAvailabilityLockEvents }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { PATCH } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue('v1')
  db.staff.findFirst.mockResolvedValue({ workProfile: 'OPERATIONAL' })
  db.staffAvailability.findUnique.mockResolvedValue({
    id: 'row1',
    venueId: 'v1',
    staffId: 'st1',
    date: new Date('2026-10-20T00:00:00.000Z'),
    deletedAt: null,
    notes: null,
    lockedAt: null,
  })
  db.staffAvailability.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'row1',
    notes: null,
    lockedAt: null,
    ...data,
  }))
  db.availabilityComment.create.mockResolvedValue({ id: 'c1' })
  recordAvailabilityLockEvents.mockResolvedValue(undefined)
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db))
})

describe('PATCH /api/admin/availability/[id]', () => {
  it('changes only the note — availability, status and lock are untouched', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({
      id: 'row1',
      venueId: 'v1',
      deletedAt: null,
      notes: 'OLD',
      lockedAt: new Date('2026-10-20T01:00:00.000Z'),
    })
    db.staffAvailability.update.mockResolvedValueOnce({
      id: 'row1',
      notes: 'RANG THE VENUE',
      lockedAt: new Date('2026-10-20T01:00:00.000Z'),
    })

    const res = await PATCH(req({ notes: '  RANG THE VENUE  ' }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    const call = db.staffAvailability.update.mock.calls[0][0]
    expect(call.data).toEqual({ notes: 'RANG THE VENUE' })
    expect(await res.json()).toMatchObject({ success: true, locked: true, notes: 'RANG THE VENUE' })
  })

  it('sets the lock fields without touching the note', async () => {
    const res = await PATCH(
      req({ locked: true, lockedReason: '  AGREED ON THE PHONE  ' }),
      { params: { id: 'row1' } },
    )

    expect(res.status).toBe(200)
    const data = db.staffAvailability.update.mock.calls[0][0].data
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedById).toBe('u1')
    expect(data.lockedReason).toBe('AGREED ON THE PHONE')
    expect(data).not.toHaveProperty('notes')
    expect(recordAvailabilityLockEvents).toHaveBeenCalledWith(
      [expect.objectContaining({ action: 'LOCK', staffId: 'st1', venueId: 'v1', actorId: 'u1' })],
      expect.anything(),
    )
  })

  it('records an UNLOCK event when clearing a previously locked day', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({
      id: 'row1',
      venueId: 'v1',
      staffId: 'st1',
      date: new Date('2026-10-20T00:00:00.000Z'),
      deletedAt: null,
      lockedAt: new Date('2026-10-20T01:00:00.000Z'),
    })

    const res = await PATCH(req({ locked: false }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(recordAvailabilityLockEvents).toHaveBeenCalledWith(
      [expect.objectContaining({ action: 'UNLOCK', staffId: 'st1', venueId: 'v1', actorId: 'u1' })],
      expect.anything(),
    )
  })

  it('does not record a lock event for an unlock of an already-unlocked day', async () => {
    const res = await PATCH(req({ locked: false }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(recordAvailabilityLockEvents).not.toHaveBeenCalled()
  })

  it('does not duplicate a LOCK event when re-locking an already-locked day', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({
      id: 'row1',
      venueId: 'v1',
      staffId: 'st1',
      date: new Date('2026-10-20T00:00:00.000Z'),
      deletedAt: null,
      lockedAt: new Date('2026-10-20T01:00:00.000Z'),
    })

    const res = await PATCH(req({ locked: true, lockedReason: 'NEW REASON' }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    // The columns/reason still update, but the history is not inflated.
    expect(db.staffAvailability.update.mock.calls[0][0].data.lockedReason).toBe('NEW REASON')
    expect(recordAvailabilityLockEvents).not.toHaveBeenCalled()
  })

  it('writes only the review note, including on a locked row', async () => {
    const lockedAt = new Date('2026-10-20T01:00:00.000Z')
    db.staffAvailability.findUnique.mockResolvedValueOnce({
      id: 'row1',
      venueId: 'v1',
      deletedAt: null,
      notes: 'OLD',
      status: 'APPROVED',
      lockedAt,
    })
    db.staffAvailability.update.mockResolvedValueOnce({
      id: 'row1',
      notes: 'OLD',
      lockedAt,
      reviewNote: 'CHECKED BY PHONE',
    })

    const res = await PATCH(req({ reviewNote: '  CHECKED BY PHONE  ' }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    const call = db.staffAvailability.update.mock.calls[0][0]
    // Exactly the review note — no status, lock, availability or series fields.
    expect(call.data).toEqual({ reviewNote: 'CHECKED BY PHONE' })
    expect(await res.json()).toMatchObject({
      success: true,
      locked: true,
      notes: 'OLD',
      reviewNote: 'CHECKED BY PHONE',
    })
  })

  it('clears the review note with an empty value', async () => {
    db.staffAvailability.update.mockResolvedValueOnce({ id: 'row1', notes: null, reviewNote: null })

    const res = await PATCH(req({ reviewNote: '   ' }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(db.staffAvailability.update.mock.calls[0][0].data).toEqual({ reviewNote: null })
    expect(await res.json()).toMatchObject({ reviewNote: null })
  })

  it('rejects a body with nothing to update', async () => {
    const res = await PATCH(req({}), { params: { id: 'row1' } })

    expect(res.status).toBe(400)
    expect(db.staffAvailability.update).not.toHaveBeenCalled()
  })
})

describe('PATCH leave processed marker (#270)', () => {
  const approvedLeave = {
    id: 'row1',
    venueId: 'v1',
    staffId: 'st1',
    date: new Date('2026-10-15T00:00:00.000Z'),
    seriesId: null,
    deletedAt: null,
    notes: 'RANG THE VENUE',
    status: 'APPROVED',
    timeOff: true,
    leaveProcessedAt: null,
    lockedAt: null,
  }

  it('marks an approved time-off day and writes a SYSTEM audit comment', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce(approvedLeave)
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))

    const res = await PATCH(
      req({ leaveProcessed: true, leaveProcessedNote: '  PAY RUN 44  ' }),
      { params: { id: 'row1' } },
    )

    expect(res.status).toBe(200)
    const data = db.staffAvailability.update.mock.calls[0][0].data
    expect(data.leaveProcessedAt).toBeInstanceOf(Date)
    expect(data.leaveProcessedById).toBe('u1')
    expect(data.leaveProcessedNote).toBe('PAY RUN 44')
    // Only the marker fields — availability, status, lock and notes untouched.
    expect(Object.keys(data).sort()).toEqual(['leaveProcessedAt', 'leaveProcessedById', 'leaveProcessedNote'])

    // The audit comment is recorded but NOT mirrored onto `notes`.
    expect(db.availabilityComment.create).toHaveBeenCalledTimes(1)
    const comment = db.availabilityComment.create.mock.calls[0][0].data
    expect(comment).toMatchObject({
      venueId: 'v1',
      staffId: 'st1',
      source: 'SYSTEM',
      authorId: 'u1',
    })
    expect(comment.body).toContain('PROCESSED')
    expect(comment.body).toContain('PAY RUN 44')
    // A comment write must never mirror to the day's note (#152).
    expect(db.staffAvailability.update).toHaveBeenCalledTimes(1)
    expect(await res.json()).toMatchObject({ leaveProcessedById: 'u1', leaveProcessedNote: 'PAY RUN 44' })
  })

  it('rejects a day that is not an approved time-off day', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({ ...approvedLeave, status: 'PENDING' })

    const res = await PATCH(req({ leaveProcessed: true }), { params: { id: 'row1' } })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'NOT AN APPROVED TIME OFF DAY' })
    expect(db.staffAvailability.update).not.toHaveBeenCalled()
    expect(db.availabilityComment.create).not.toHaveBeenCalled()
  })

  it('rejects an approved day that is not time off', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({ ...approvedLeave, timeOff: false })

    const res = await PATCH(req({ leaveProcessed: true }), { params: { id: 'row1' } })

    expect(res.status).toBe(400)
    expect(db.staffAvailability.update).not.toHaveBeenCalled()
  })

  it('undoes the marker and keeps the SYSTEM comment as the record', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce({
      ...approvedLeave,
      leaveProcessedAt: new Date('2026-10-16T00:00:00.000Z'),
      leaveProcessedById: 'u1',
      leaveProcessedNote: 'PAY RUN 44',
    })
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))

    const res = await PATCH(req({ leaveProcessed: false }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(db.staffAvailability.update.mock.calls[0][0].data).toEqual({
      leaveProcessedAt: null,
      leaveProcessedById: null,
      leaveProcessedNote: null,
    })
    expect(db.availabilityComment.create.mock.calls[0][0].data.body).toContain('NOT PROCESSED')
    expect(await res.json()).toMatchObject({ leaveProcessedAt: null })
  })

  it('undoing an unprocessed day still records the SYSTEM comment', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce(approvedLeave)
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))

    const res = await PATCH(req({ leaveProcessed: false }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(db.staffAvailability.update.mock.calls[0][0].data).toEqual({
      leaveProcessedAt: null,
      leaveProcessedById: null,
      leaveProcessedNote: null,
    })
    expect(db.availabilityComment.create).toHaveBeenCalledTimes(1)
    expect(db.availabilityComment.create.mock.calls[0][0].data.body).toContain('NOT PROCESSED')
  })

  it('writes the marker and its audit comment in one transaction', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce(approvedLeave)
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))

    const res = await PATCH(req({ leaveProcessed: true }), { params: { id: 'row1' } })

    expect(res.status).toBe(200)
    expect(db.$transaction).toHaveBeenCalledTimes(1)
    // The comment is written inside the same transaction client.
    expect(db.availabilityComment.create).toHaveBeenCalledTimes(1)
  })

  it('surfaces a failed audit comment instead of returning a successful response', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce(approvedLeave)
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))
    db.availabilityComment.create.mockRejectedValueOnce(new Error('comment write failed'))

    await expect(PATCH(req({ leaveProcessed: true }), { params: { id: 'row1' } }))
      .rejects.toThrow('comment write failed')
  })

  it('caps the note at the comment limit', async () => {
    db.staffAvailability.findUnique.mockResolvedValueOnce(approvedLeave)
    db.staffAvailability.update.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      ...approvedLeave,
      ...data,
    }))

    await PATCH(req({ leaveProcessed: true, leaveProcessedNote: 'X'.repeat(600) }), { params: { id: 'row1' } })

    expect(db.staffAvailability.update.mock.calls[0][0].data.leaveProcessedNote).toHaveLength(500)
    expect(db.availabilityComment.create.mock.calls[0][0].data.body.length).toBeLessThan(600)
  })
})
