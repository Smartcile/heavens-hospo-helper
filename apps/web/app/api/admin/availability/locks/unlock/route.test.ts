import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, unlockAvailabilityDays } = vi.hoisted(() => ({
  db: {
    staffAvailability: { findMany: vi.fn() },
    staff: { findFirst: vi.fn(), findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  unlockAvailabilityDays: vi.fn(),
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
vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/availability.server', () => ({ unlockAvailabilityDays }))

import { POST } from './route'

function req(body: unknown): NextRequest {
  return {
    json: async () => body,
    cookies: { get: () => undefined },
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue(null)
  db.staffAvailability.findMany.mockResolvedValue([
    { id: 'r1', staffId: 'st1' },
    { id: 'r2', staffId: 'st1' },
  ])
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  db.staffPermission.findUnique.mockResolvedValue(null)
  unlockAvailabilityDays.mockResolvedValue({ unlocked: ['2026-12-10', '2026-12-17'], count: 2 })
})

describe('POST /api/admin/availability/locks/unlock', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    const res = await POST(req({ ids: ['r1'] }))
    expect(res.status).toBe(401)
  })

  it('returns 403 without the edit grant', async () => {
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }))
    const res = await POST(req({ ids: ['r1'] }))
    expect(res.status).toBe(403)
  })

  it('requires at least one id', async () => {
    expect((await POST(req({}))).status).toBe(400)
    expect((await POST(req({ ids: [] }))).status).toBe(400)
    expect(unlockAvailabilityDays).not.toHaveBeenCalled()
  })

  it('rejects more than 200 ids', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `r${i}`)
    const res = await POST(req({ ids }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'UNLOCK 200 DAYS AT A TIME — NARROW THE SELECTION',
    })
    expect(unlockAvailabilityDays).not.toHaveBeenCalled()
  })

  it('unlocks only venue rows and records the reason / actor', async () => {
    const res = await POST(req({ ids: ['r1', 'r2'], venueId: 'v1', reason: '  CHECKED  ' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(db.staffAvailability.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['r1', 'r2'] }, venueId: 'v1', deletedAt: null, lockedAt: { not: null } },
      }),
    )
    expect(unlockAvailabilityDays).toHaveBeenCalledWith({
      staffId: 'st1',
      venueId: 'v1',
      ids: ['r1', 'r2'],
      actorId: 'u1',
      reason: 'CHECKED',
    })
    expect(json).toMatchObject({ success: true, count: 2 })
  })

  it('rejects a single-venue MANAGER naming another venue, and locks an unscoped request to their own venue', async () => {
    getManagerVenueId.mockReturnValue('v1')
    getServerSession.mockResolvedValueOnce({
      user: { id: 'mu1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    const blocked = await POST(req({ ids: ['r1'], venueId: 'v2' }))
    expect(blocked.status).toBe(403)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()

    await POST(req({ ids: ['r1'] }))
    expect(db.staffAvailability.findMany.mock.calls[0][0].where.venueId).toBe('v1')
  })

  it('groups a cross-person selection by staff so the helper stays scoped', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { id: 'r1', staffId: 'st1' },
      { id: 'r2', staffId: 'st2' },
    ])
    unlockAvailabilityDays
      .mockResolvedValueOnce({ unlocked: ['2026-12-10'], count: 1 })
      .mockResolvedValueOnce({ unlocked: ['2026-12-17'], count: 1 })

    const res = await POST(req({ ids: ['r1', 'r2'], venueId: 'v1' }))
    const json = await res.json()

    expect(unlockAvailabilityDays).toHaveBeenCalledTimes(2)
    expect(unlockAvailabilityDays.mock.calls.map((c) => c[0].staffId).sort()).toEqual(['st1', 'st2'])
    expect(json).toMatchObject({ count: 2, unlocked: ['2026-12-10', '2026-12-17'] })
  })

  it('ignores ids that are not locked / not in the venue', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])

    const res = await POST(req({ ids: ['other'], venueId: 'v1' }))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(unlockAvailabilityDays).not.toHaveBeenCalled()
    expect(json).toMatchObject({ success: true, count: 0, unlocked: [] })
  })
})
