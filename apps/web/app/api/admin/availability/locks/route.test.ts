import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, resolveScopedVenueId, getManagerVenueId, getAccessibleVenueIds, loadSeriesSummaries } = vi.hoisted(() => ({
  db: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    availabilityLockEvent: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getManagerVenueId: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
  loadSeriesSummaries: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId, getAccessibleVenueIds, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/availability.server', () => ({
  loadSeriesSummaries,
  mapAvailabilityEntry: (row: Record<string, unknown>) => ({
    id: row.id,
    staffId: row.staffId,
    date: (row.date as Date).toISOString().slice(0, 10),
    type: row.type,
    isAllDay: true,
    startTime: null,
    endTime: null,
    windows: [],
    status: row.status,
    timeOff: false,
    notes: null,
    reason: null,
    reviewNote: null,
    seriesId: row.seriesId ?? null,
    seriesEndDate: null,
    lockedAt: row.lockedAt ? (row.lockedAt as Date).toISOString() : null,
    lockedById: row.lockedById ?? null,
    lockedReason: row.lockedReason ?? null,
    declinedAt: null,
    leaveProcessedAt: null,
    leaveProcessedById: null,
    leaveProcessedNote: null,
  }),
}))

import { GET } from './route'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { shiftDay } from '@/lib/date-nav'

function makeReq(url: string): NextRequest {
  return {
    nextUrl: new URL(url),
    cookies: { get: () => undefined },
  } as unknown as NextRequest
}

const utcDay = (key: string) => new Date(`${key}T00:00:00Z`)
const lockedRow = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  staffId: 'st1',
  date: utcDay('2026-12-10'),
  type: 'AVAILABLE',
  status: 'APPROVED',
  lockedAt: new Date('2026-12-01T01:00:00Z'),
  lockedById: 'm1',
  lockedReason: 'PHONE',
  seriesId: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockImplementation((session: { user: { role: string; venueId: string } }, _req: unknown, requested?: string | null) => ({
    venueId: session.user.role === 'MANAGER' ? session.user.venueId : (requested || session.user.venueId),
  }))
  getManagerVenueId.mockReturnValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  db.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  db.staff.findMany.mockResolvedValue([
    { id: 'st1', firstName: 'TAYLOR', lastName: 'REED' },
    { id: 'm1', firstName: 'SAM', lastName: 'LEE' },
  ])
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staffAvailability.findMany.mockResolvedValue([lockedRow()])
  db.availabilityLockEvent.findMany.mockResolvedValue([])
  loadSeriesSummaries.mockResolvedValue([])
})

describe('GET /api/admin/availability/locks', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks'))
    expect(res.status).toBe(401)
  })

  it('returns 403 when the view grant is missing', async () => {
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }))
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks'))
    expect(res.status).toBe(403)
  })

  it('defaults to the venue-local today → +90 days and only locked live rows', async () => {
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1'))
    const json = await res.json()

    const today = formatDateKey(getTodayDate('Pacific/Auckland'))
    expect(res.status).toBe(200)
    expect(json).toMatchObject({ today, from: today, to: shiftDay(today, 90), status: 'ALL' })
    const where = db.staffAvailability.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ venueId: 'v1', deletedAt: null, lockedAt: { not: null } })
    expect(where.date).toEqual({ gte: utcDay(today), lte: utcDay(shiftDay(today, 90)) })
    expect(json.rows[0]).toMatchObject({ id: 'a1', staffName: 'TAYLOR REED', lockedByName: 'SAM LEE' })
    // Soft-deleted staff never appear in the picker, and the lock actor lookup
    // still resolves historical names by id.
    expect(db.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, workProfile: 'OPERATIONAL' },
      }),
    )
    // Historical row/actor names are resolved by id without a profile filter.
    expect(db.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['st1', 'm1'] } },
      }),
    )
  })

  it('falls back to the ADMIN home venue when no cookie or param names a venue', async () => {
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks'))
    expect(res.status).toBe(200)
    expect(db.staffAvailability.findMany.mock.calls[0][0].where.venueId).toBe('v1')
    expect(resolveScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
  })

  it('locks a MANAGER to their own venue', async () => {
    getServerSession.mockResolvedValueOnce({
      user: { id: 'mu1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v2'))
    expect(res.status).toBe(200)
    expect(db.staffAvailability.findMany.mock.calls[0][0].where.venueId).toBe('v1')
  })

  it('refuses an ADMIN a venue they cannot access', async () => {
    resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v2'))
    expect(res.status).toBe(403)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })

  it('applies the status and staff filters to the query', async () => {
    await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1&status=pending&staffId=st1'))
    const where = db.staffAvailability.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ status: 'PENDING', staffId: 'st1' })
    expect(db.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'st1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('rejects an invalid date window', async () => {
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1&from=10-12-2026'))
    expect(res.status).toBe(400)
  })

  it('rejects a start after the end', async () => {
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1&from=2026-12-10&to=2026-12-01'))
    expect(res.status).toBe(400)
  })

  it('returns 404 for a staff filter outside the venue', async () => {
    db.staff.findFirst.mockResolvedValueOnce(null)
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1&staffId=other'))
    expect(res.status).toBe(404)
  })

  it('caps rows at 500 and reports truncated', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce(
      Array.from({ length: 501 }, (_, i) => lockedRow({ id: `a${i}`, date: utcDay(shiftDay('2026-12-10', i)) })),
    )
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1'))
    const json = await res.json()
    expect(json.rows).toHaveLength(500)
    expect(json.truncated).toBe(true)
    expect(json.counts.total).toBe(500)
  })

  it('keeps an event history for a day that is no longer locked', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])
    db.availabilityLockEvent.findMany.mockResolvedValueOnce([
      { id: 'e1', staffId: 'st1', date: utcDay('2026-12-10'), action: 'UNLOCK', actorId: 'm1', reason: null, createdAt: new Date('2026-12-02T01:00:00Z') },
    ])

    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1'))
    const json = await res.json()

    expect(json.rows).toEqual([])
    expect(json.events).toHaveLength(1)
    expect(json.events[0]).toMatchObject({ action: 'UNLOCK', date: '2026-12-10' })
  })

  it('returns the events with actor names and event counts', async () => {
    db.staff.findMany.mockResolvedValue([
      { id: 'st1', firstName: 'TAYLOR', lastName: 'REED' },
      { id: 'm1', firstName: 'SAM', lastName: 'LEE' },
    ])
    db.availabilityLockEvent.findMany.mockResolvedValueOnce([
      { id: 'e1', staffId: 'st1', date: utcDay('2026-12-10'), action: 'LOCK', actorId: 'm1', reason: 'PHONE', createdAt: new Date('2026-12-01T01:00:00Z') },
      { id: 'e2', staffId: 'st1', date: utcDay('2026-12-10'), action: 'UNLOCK', actorId: 'm1', reason: null, createdAt: new Date('2026-12-02T01:00:00Z') },
    ])

    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1'))
    const json = await res.json()
    expect(json.events).toEqual([
      expect.objectContaining({ id: 'e1', action: 'LOCK', actorName: 'SAM LEE', reason: 'PHONE' }),
      expect.objectContaining({ id: 'e2', action: 'UNLOCK', actorName: 'SAM LEE' }),
    ])
    expect(json.eventCounts).toEqual({ total: 2, locks: 1, unlocks: 1 })
  })

  it('caps events at 1000 and reports truncated', async () => {
    db.availabilityLockEvent.findMany.mockResolvedValueOnce(
      Array.from({ length: 1001 }, (_, i) => ({
        id: `e${i}`,
        staffId: 'st1',
        date: utcDay('2026-12-10'),
        action: 'LOCK',
        actorId: null,
        reason: null,
        createdAt: new Date('2026-12-01T01:00:00Z'),
      })),
    )
    const res = await GET(makeReq('http://localhost/api/admin/availability/locks?venueId=v1'))
    const json = await res.json()
    expect(json.events).toHaveLength(1000)
    expect(json.truncated).toBe(true)
  })
})
