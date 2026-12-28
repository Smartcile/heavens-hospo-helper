import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, saveAvailability } = vi.hoisted(() => ({
  db: {
    staff: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
    position: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn(), count: vi.fn() },
    availabilityEditRequest: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  saveAvailability: vi.fn(),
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
vi.mock('@/lib/availability.server', () => ({
  loadSeriesSummaries: vi.fn(async () => []),
  mapAvailabilityEntry: vi.fn((r: { id: string }) => ({ id: r.id })),
  mapEditRequest: vi.fn((r: { id: string }) => ({ id: r.id })),
  parseRepeat: vi.fn(() => null),
  parseScope: vi.fn(() => null),
  saveAvailability,
}))

import { GET, POST } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue('v1')
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staffAvailability.count.mockResolvedValue(0)
})

describe('GET /api/admin/availability (off-range edit requests)', () => {
  it('limits the staff list to OPERATIONAL profiles (#421)', async () => {
    db.venue.findUnique.mockResolvedValue({ availabilityPresets: null })
    db.staff.findMany.mockResolvedValue([])
    db.position.findMany.mockResolvedValue([])
    db.staffAvailability.findMany.mockResolvedValue([])
    db.availabilityEditRequest.findMany.mockResolvedValue([])

    await GET(new NextRequest('http://localhost/api/admin/availability?venueId=v1'))

    expect(db.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workProfile: 'OPERATIONAL' }),
        orderBy: [
          { sortOrder: { sort: 'asc', nulls: 'last' } },
          { firstName: 'asc' },
          { lastName: 'asc' },
        ],
      }),
    )
  })

  it('includes the current day for a request outside the visible range', async () => {
    db.venue.findUnique.mockResolvedValue({ availabilityPresets: null })
    db.staff.findMany.mockResolvedValue([
      { id: 'st1', firstName: 'ANN', lastName: 'LEE', employmentType: 'FULL_TIME', positions: [] },
    ])
    db.position.findMany.mockResolvedValue([])
    db.staffAvailability.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'off1', staffId: 'st1', date: new Date('2026-10-15T00:00:00Z'), seriesId: null },
      ])
    db.availabilityEditRequest.findMany.mockResolvedValue([
      {
        id: 'r1',
        staffId: 'st1',
        date: new Date('2026-10-15T00:00:00Z'),
        action: 'SET',
        scope: 'THIS',
        payload: {},
        reason: null,
        status: 'PENDING',
        reviewNote: null,
        createdAt: new Date(),
        seriesId: null,
      },
    ])

    const res = await GET(
      new NextRequest('http://localhost/api/admin/availability?venueId=v1&start=2026-10-26&end=2026-11-01'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.entries).toEqual([{ id: 'off1' }])
    expect(db.staffAvailability.findMany).toHaveBeenCalledTimes(3)
  })

  it('loads every off-range target day of a request, not only its anchor', async () => {
    db.venue.findUnique.mockResolvedValue({ availabilityPresets: null })
    db.staff.findMany.mockResolvedValue([
      { id: 'st1', firstName: 'ANN', lastName: 'LEE', employmentType: 'FULL_TIME', positions: [] },
    ])
    db.position.findMany.mockResolvedValue([])
    db.staffAvailability.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
    db.availabilityEditRequest.findMany.mockResolvedValue([{
      id: 'r1',
      staffId: 'st1',
      date: new Date('2026-10-27T00:00:00Z'),
      action: 'SET',
      scope: 'FROM',
      payload: { writeDates: ['2026-10-27', '2026-11-03'], removeDates: ['2026-11-10'] },
      reason: null,
      status: 'PENDING',
      reviewNote: null,
      createdAt: new Date(),
      seriesId: 's1',
    }])

    await GET(new NextRequest('http://localhost/api/admin/availability?venueId=v1&start=2026-12-01&end=2026-12-07'))

    const requestRowsCall = db.staffAvailability.findMany.mock.calls[2][0]
    expect(requestRowsCall.where.OR).toEqual([
      { staffId: 'st1', date: new Date('2026-10-27T00:00:00Z') },
      { staffId: 'st1', date: new Date('2026-11-03T00:00:00Z') },
      { staffId: 'st1', date: new Date('2026-11-10T00:00:00Z') },
    ])
  })

  it('badges the approved time off still to process (#270)', async () => {
    db.venue.findUnique.mockResolvedValue({ availabilityPresets: null })
    db.staff.findMany.mockResolvedValue([])
    db.position.findMany.mockResolvedValue([])
    db.staffAvailability.findMany.mockResolvedValue([])
    db.availabilityEditRequest.findMany.mockResolvedValue([])
    db.staffAvailability.count.mockResolvedValue(3)

    const res = await GET(
      new NextRequest('http://localhost/api/admin/availability?venueId=v1&start=2026-10-26&end=2026-11-01'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.leaveToProcessCount).toBe(3)
    expect(db.staffAvailability.count).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, timeOff: true, status: 'APPROVED', leaveProcessedAt: null },
    })
  })

  it('returns the venue-local today, not the UTC day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-08T20:00:00Z')) // 09:00 on the 9th in Auckland
    try {
      db.venue.findUnique.mockResolvedValue({
        availabilityPresets: null,
        availabilityCutoff: { day: 4, time: '17:00' },
        timezone: 'Pacific/Auckland',
      })
      db.staff.findMany.mockResolvedValue([])
      db.position.findMany.mockResolvedValue([])
      db.staffAvailability.findMany.mockResolvedValue([])
      db.availabilityEditRequest.findMany.mockResolvedValue([])

      const res = await GET(
        new NextRequest('http://localhost/api/admin/availability?venueId=v1&start=2026-11-09&end=2026-11-15'),
      )
      const body = await res.json()

      expect(res.status).toBe(200)
      // UTC is still 2026-11-08; the venue day is 2026-11-09.
      expect(body.today).toBe('2026-11-09')
      // The cut-off warning uses the same venue-local clock (09:00 = 540 min).
      expect(body.cutoff).toEqual({ day: 4, time: '17:00' })
      expect(body.nowMinutes).toBe(540)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('GET /api/admin/availability (preset audiences)', () => {
  it('returns only BOTH + ADMIN preset sections', async () => {
    const preset = (key: string) => ({ key, startTime: '07:00', endTime: '08:00' })
    db.venue.findUnique.mockResolvedValue({
      availabilityPresets: {
        sections: [
          { id: 'both', name: 'BOTH', audience: 'BOTH', presets: [preset('a')] },
          { id: 'admin', name: 'ADMIN', audience: 'ADMIN', presets: [preset('b')] },
          { id: 'worker', name: 'WORKER', audience: 'WORKER', presets: [preset('c')] },
        ],
      },
    })
    db.staff.findMany.mockResolvedValue([])
    db.position.findMany.mockResolvedValue([])
    db.staffAvailability.findMany.mockResolvedValue([])
    db.availabilityEditRequest.findMany.mockResolvedValue([])

    const res = await GET(
      new NextRequest('http://localhost/api/admin/availability?venueId=v1&start=2026-10-26&end=2026-11-01'),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.presets.map((section: { id: string }) => section.id)).toEqual(['both', 'admin'])
  })
})

describe('POST /api/admin/availability (admin-only target)', () => {
  it('rejects an ADMIN_ONLY target with a 400 (#421)', async () => {
    db.staff.findFirst.mockResolvedValueOnce({ id: 'st1', workProfile: 'ADMIN_ONLY' })
    const res = await POST(req({
      staffId: 'st1',
      date: '2026-10-08',
      availability: { isAllDay: true, type: 'UNAVAILABLE' },
    }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED' })
    expect(saveAvailability).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/availability (locked day)', () => {
  it('returns 409 with the locked dates instead of writing', async () => {
    saveAvailability.mockResolvedValueOnce({
      error: 'LOCKED — UNLOCK FIRST',
      locked: ['2026-10-08'],
    })

    const res = await POST(req({
      staffId: 'st1',
      date: '2026-10-08',
      availability: { isAllDay: true, type: 'UNAVAILABLE' },
    }))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'LOCKED — UNLOCK FIRST', locked: ['2026-10-08'] })
  })
})

describe('POST /api/admin/availability (overlapping series)', () => {
  beforeEach(() => {
    saveAvailability.mockResolvedValue({ mode: 'SAVED', plan: {}, skipped: [] })
  })

  const conflict = {
    mode: 'CONFLICT',
    needs: 'BOTH',
    conflicts: [{ seriesId: 'b', dates: ['2026-10-15'], startDate: '2026-10-01', endDate: '2026-12-31', count: 1 }],
    takeoverDates: ['2026-10-22'],
    locked: ['2026-10-29'],
  }

  it('returns 409 OVERLAPPING SERIES with the conflicts and locked days', async () => {
    saveAvailability.mockResolvedValueOnce(conflict)

    const res = await POST(req({
      staffId: 'st1',
      date: '2026-10-08',
      availability: { isAllDay: true, type: 'UNAVAILABLE' },
    }))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'OVERLAPPING SERIES',
      conflicts: conflict.conflicts,
      takeoverDates: ['2026-10-22'],
      locked: ['2026-10-29'],
      needs: 'BOTH',
    })
  })

  it('passes confirmOverlap / overlapAction / confirmUnlock and allows MERGE', async () => {
    const res = await POST(req({
      staffId: 'st1',
      date: '2026-10-08',
      availability: { isAllDay: true, type: 'UNAVAILABLE' },
      confirmOverlap: true,
      overlapAction: 'MERGE',
      confirmUnlock: true,
    }))

    expect(res.status).toBe(200)
    expect(saveAvailability).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmOverlap: true,
        overlapAction: 'MERGE',
        confirmUnlock: true,
        unlockOnly: false,
      }),
      expect.objectContaining({ bypass: true, canMerge: true }),
    )
  })

  it('passes unlockOnly through and returns the UNLOCKED result', async () => {
    saveAvailability.mockResolvedValueOnce({ mode: 'UNLOCKED', unlocked: ['2026-10-29'] })

    const res = await POST(req({
      staffId: 'st1',
      date: '2026-10-08',
      availability: { isAllDay: true, type: 'UNAVAILABLE' },
      unlockOnly: true,
      confirmUnlock: true,
    }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ mode: 'UNLOCKED', unlocked: ['2026-10-29'] })
    expect(saveAvailability).toHaveBeenCalledWith(
      expect.objectContaining({ unlockOnly: true, confirmUnlock: true }),
      expect.anything(),
    )
  })
})
