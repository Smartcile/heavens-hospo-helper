import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, clearAvailability, parseScope, unlockAvailabilityDays } = vi.hoisted(() => ({
  db: {
    staff: { findFirst: vi.fn(), findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    availabilityEditRequest: { updateMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  clearAvailability: vi.fn(),
  parseScope: vi.fn((raw: unknown) => raw ?? null),
  unlockAvailabilityDays: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/availability.server', () => ({ clearAvailability, parseScope, unlockAvailabilityDays }))

import { SERIES_DELETED_NOTE } from '@/lib/availability-history'
import { POST } from './route'

function req(body: unknown): NextRequest {
  return {
    json: async () => body,
    cookies: { get: () => undefined },
  } as unknown as NextRequest
}

const body = { staffId: 'st1', venueId: 'v1', date: '2026-10-08', scope: 'ALL', seriesId: 's1' }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staff.findUnique.mockResolvedValue({ restricted: false })
  db.staffPermission.findUnique.mockResolvedValue(null)
  db.staffAvailability.findMany.mockResolvedValue([
    { date: new Date('2026-10-01T00:00:00.000Z') },
    { date: new Date('2026-10-08T00:00:00.000Z') },
    { date: new Date('2026-10-15T00:00:00.000Z') },
  ])
  db.availabilityEditRequest.updateMany.mockResolvedValue({ count: 0 })
  clearAvailability.mockResolvedValue({ mode: 'SAVED', skipped: [], plan: { removeDates: [] } })
  unlockAvailabilityDays.mockResolvedValue({ unlocked: [], count: 0 })
})

describe('POST /api/admin/availability/delete-series', () => {
  it('allows a restricted manager holding team.availability.edit', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    db.staff.findUnique.mockResolvedValue({
      role: 'MANAGER',
      restricted: true,
      permissions: [{ permissionKey: 'team.availability.edit' }],
      accessRoles: [],
    })

    const res = await POST(req(body))
    expect(res.status).toBe(200)
    expect(clearAvailability).toHaveBeenCalled()
  })

  it('refuses a restricted manager without the edit grant', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    db.staff.findUnique.mockResolvedValue({
      role: 'MANAGER',
      restricted: true,
      permissions: [],
      accessRoles: [],
    })

    const res = await POST(req(body))
    expect(res.status).toBe(403)
    expect(clearAvailability).not.toHaveBeenCalled()
  })

  it('requires a series day', async () => {
    const res = await POST(req({ ...body, seriesId: null }))
    expect(res.status).toBe(400)
    expect(clearAvailability).not.toHaveBeenCalled()
  })

  it('refuses staff from another venue', async () => {
    db.staff.findFirst.mockResolvedValue(null)

    const res = await POST(req(body))
    expect(res.status).toBe(404)
    expect(clearAvailability).not.toHaveBeenCalled()
  })

  it('does not unlock anything without unlockDates', async () => {
    await POST(req(body))
    expect(unlockAvailabilityDays).not.toHaveBeenCalled()
  })

  it('unlocks the selected dates before clearing', async () => {
    unlockAvailabilityDays.mockResolvedValueOnce({ unlocked: ['2026-10-08'], count: 1 })

    const res = await POST(req({ ...body, unlockDates: ['2026-10-08'] }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(unlockAvailabilityDays).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      dates: ['2026-10-08'],
      actorId: 'u1',
      reason: 'SERIES DELETED',
    })
    expect(unlockAvailabilityDays.mock.invocationCallOrder[0])
      .toBeLessThan(clearAvailability.mock.invocationCallOrder[0])
    expect(json).toMatchObject({ unlocked: ['2026-10-08'], unlockedCount: 1 })
  })

  it('ignores an unlock date outside the requested scope', async () => {
    await POST(req({ ...body, scope: 'THIS', unlockDates: ['2026-10-08', '2026-10-15'] }))

    expect(unlockAvailabilityDays).toHaveBeenCalledWith(
      expect.objectContaining({ dates: ['2026-10-08'] }),
    )
  })

  it('forbids an ADMIN acting on a venue they cannot access', async () => {
    const res = await POST(req({ ...body, venueId: 'v2' }))

    expect(res.status).toBe(403)
    expect(clearAvailability).not.toHaveBeenCalled()
    expect(unlockAvailabilityDays).not.toHaveBeenCalled()
  })

  it('forwards the scope and discards pending requests for the removed days', async () => {
    clearAvailability.mockResolvedValueOnce({
      mode: 'SAVED',
      skipped: ['2026-10-15'],
      plan: { removeDates: ['2026-10-08', '2026-10-15'] },
    })

    const res = await POST(req({ ...body, scope: 'FROM' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json).toMatchObject({ mode: 'SAVED', skipped: ['2026-10-15'] })
    expect(clearAvailability).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 'st1', venueId: 'v1', dateKey: '2026-10-08', scope: 'FROM', seriesId: 's1' }),
      expect.objectContaining({ bypass: true }),
    )
    expect(db.availabilityEditRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffId: 'st1',
          venueId: 'v1',
          status: 'PENDING',
          date: { in: [new Date('2026-10-08T00:00:00.000Z'), new Date('2026-10-15T00:00:00.000Z')] },
        }),
        data: {
          deletedAt: expect.any(Date),
          // A manager removed the request with the series — never a worker withdrawal.
          status: 'DISCARDED',
          reviewedById: 'u1',
          reviewedAt: expect.any(Date),
          reviewNote: SERIES_DELETED_NOTE,
        },
      }),
    )
  })

  it('returns 409 when every target day is locked', async () => {
    clearAvailability.mockResolvedValueOnce({ error: 'LOCKED — UNLOCK FIRST', locked: ['2026-10-08'] })

    const res = await POST(req(body))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'LOCKED — UNLOCK FIRST', locked: ['2026-10-08'] })
    expect(db.availabilityEditRequest.updateMany).not.toHaveBeenCalled()
  })
})
