import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, getAccessibleVenueIds } = vi.hoisted(() => ({
  db: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
// Keep the real scoped-venue resolver so the MANAGER lock is the production rule.
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual, getManagerVenueId, getAccessibleVenueIds }
})
vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { GET } from './route'

const req = (query = '') =>
  new NextRequest(`http://localhost/api/admin/availability/time-off${query ? `?${query}` : ''}`)

const leaveRow = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  staffId: 'st1',
  venueId: 'v1',
  date: new Date('2026-10-15T00:00:00Z'),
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
  leaveProcessedAt: null,
  leaveProcessedById: null,
  leaveProcessedNote: null,
  ...over,
})

const staffRows = [
  { id: 'st1', firstName: 'ANN', lastName: 'LEE', isActive: true, deletedAt: null },
  { id: 'u1', firstName: 'JO', lastName: 'MANAGER', isActive: true, deletedAt: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v3'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue('v1')
  getAccessibleVenueIds.mockReturnValue(['v1'])
  db.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staff.findMany.mockResolvedValue(staffRows)
  db.staffAvailability.findMany.mockResolvedValue([])
})

describe('GET /api/admin/availability/time-off', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req())).status).toBe(401)
  })

  it('guards on team.availability.view and returns its 403 untouched', async () => {
    guardAccess.mockResolvedValueOnce(new Response('no', { status: 403 }))
    const res = await GET(req())
    expect(res.status).toBe(403)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })

  it('locks a MANAGER to their effective venue and ignores ?venueId', async () => {
    getServerSession.mockResolvedValueOnce({
      user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    const res = await GET(req('venueId=v2&from=2026-10-01&to=2026-10-31'))

    expect(res.status).toBe(200)
    expect(db.staffAvailability.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ venueId: 'v1' }),
    }))
  })

  it('forbids an ADMIN asking for an inaccessible venue', async () => {
    const res = await GET(req('venueId=v9'))
    expect(res.status).toBe(403)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })

  it('defaults to the last 90 → next 90 venue days and asks only for approved live time off', async () => {
    const res = await GET(req())
    const body = await res.json()

    expect(res.status).toBe(200)
    const { from, to } = body as { from: string; to: string }
    const span = (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000
    expect(span).toBe(179)

    const where = db.staffAvailability.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      timeOff: true,
      status: 'APPROVED',
      date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) },
    })
    expect(body.timezone).toBe('Pacific/Auckland')
    expect(body.truncated).toBe(false)
  })

  it('defaults to TO PROCESS but counts both sides, and resolves who processed a day', async () => {
    db.staffAvailability.findMany.mockResolvedValue([
      leaveRow({ id: 'a1' }),
      leaveRow({
        id: 'a2',
        date: new Date('2026-10-22T00:00:00Z'),
        leaveProcessedAt: new Date('2026-10-23T01:00:00Z'),
        leaveProcessedById: 'u1',
        leaveProcessedNote: 'PAY RUN 44',
      }),
    ])

    const body = await (await GET(req())).json()

    expect(body.rows).toHaveLength(1)
    expect(body.rows[0]).toMatchObject({
      id: 'a1',
      staffName: 'ANN LEE',
      processedByName: null,
      leaveProcessedAt: null,
    })
    expect(body.counts).toEqual({ total: 2, toProcess: 1, processed: 1 })
    expect(body.staff.map((s: { id: string }) => s.id)).toContain('st1')
  })

  it('shows both sides with processed=ALL and only the stamped days with PROCESSED', async () => {
    db.staffAvailability.findMany.mockResolvedValue([
      leaveRow({ id: 'a1' }),
      leaveRow({
        id: 'a2',
        date: new Date('2026-10-22T00:00:00Z'),
        leaveProcessedAt: new Date('2026-10-23T01:00:00Z'),
        leaveProcessedById: 'u1',
      }),
    ])

    const all = await (await GET(req('processed=ALL'))).json()
    expect(all.rows.map((r: { id: string }) => r.id)).toEqual(['a1', 'a2'])
    expect(all.rows[1].processedByName).toBe('JO MANAGER')

    const done = await (await GET(req('processed=PROCESSED'))).json()
    expect(done.rows.map((r: { id: string }) => r.id)).toEqual(['a2'])
  })

  it('passes the staff filter through and 404s a person outside the venue', async () => {
    const res = await GET(req('staffId=st1&from=2026-10-01&to=2026-10-31'))
    expect(res.status).toBe(200)
    expect(db.staffAvailability.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ staffId: 'st1' }),
    }))

    db.staff.findFirst.mockResolvedValueOnce(null)
    expect((await GET(req('staffId=st2&from=2026-10-01&to=2026-10-31'))).status).toBe(404)
  })

  it('caps the list and reports truncation', async () => {
    db.staffAvailability.findMany.mockResolvedValue(
      Array.from({ length: 501 }, (_, i) => leaveRow({
        id: `a${i}`,
        date: new Date(`2026-10-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`),
      })),
    )

    const body = await (await GET(req('processed=ALL'))).json()

    expect(body.truncated).toBe(true)
    expect(body.rows).toHaveLength(500)
    expect(db.staffAvailability.findMany.mock.calls[0][0].take).toBe(501)
  })

  it('excludes ADMIN_ONLY from the people picker unless they have existing leave history (#421)', async () => {
    db.staff.findMany.mockResolvedValue([
      ...staffRows,
      { id: 'adm', firstName: 'ADMIN', lastName: 'ONLY', isActive: true, deletedAt: null, workProfile: 'ADMIN_ONLY' },
    ])
    db.staffAvailability.findMany.mockResolvedValue([])
    const noHistory = await (await GET(req('processed=ALL'))).json()
    expect(noHistory.staff.map((s: { id: string }) => s.id)).not.toContain('adm')

    db.staffAvailability.findMany.mockResolvedValue([leaveRow({ staffId: 'adm' })])
    const withHistory = await (await GET(req('processed=ALL'))).json()
    expect(withHistory.staff.map((s: { id: string }) => s.id)).toContain('adm')
    expect(withHistory.rows[0].staffName).toBe('ADMIN ONLY')
  })

  it('rejects impossible dates and a backwards range', async () => {
    expect((await GET(req('from=2026-99-99'))).status).toBe(400)
    expect((await GET(req('from=2026-10-31&to=2026-10-01'))).status).toBe(400)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })
})
