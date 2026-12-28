import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    area: { findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    openShiftClaim: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))

import { GET } from '@/app/api/admin/event-roster/route'

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.venue.findUnique.mockResolvedValue({ lastExternalSyncAt: null })
  prisma.area.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.openShiftClaim.findMany.mockResolvedValue([])
  prisma.position.findMany.mockResolvedValue([])
})

describe('GET /api/admin/event-roster union read', () => {
  it('reads the venue’s rooms plus rooms shared into it', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/event-roster?start=2026-11-26&end=2026-11-26'))
    expect(res.status).toBe(200)
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          OR: [
            { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
          ],
        },
      }),
    )
  })

  it('includes events in a shared room as well as the venue’s own events', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/event-roster?start=2026-11-26&end=2026-11-26'))
    expect(res.status).toBe(200)
    const where = prisma.calendarEvent.findMany.mock.calls[0][0].where
    expect(where.AND).toContainEqual({
      OR: [
        { venueId: 'v1' },
        {
          area: {
            deletedAt: null,
            OR: [
              { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
            ],
          },
        },
      ],
    })
  })

  it('redacts another venue’s event inside a shared room (#321)', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'a2', name: 'SHARED ROOM', colour: null, capacity: 40, venueId: 'v2', floorPlan: null },
    ])
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        id: 'e-shared',
        venueId: 'v2',
        feedId: 'feed-src',
        areaId: 'a2',
        title: 'SOURCE EVENT',
        description: 'PRIVATE NOTES',
        location: 'BACK ENTRANCE',
        source: 'ICAL',
        uid: 'uid-src',
        startsAt: new Date('2026-11-26T18:00:00Z'),
        endsAt: new Date('2026-11-26T22:00:00Z'),
        allDay: false,
        pax: 30,
        pdfPath: '/uploads/beo.pdf',
        pdfUrl: 'https://example.test/beo.pdf',
        floorPlanSlug: null,
        floorPlanName: null,
        feed: { areaId: 'a2' },
        area: { venueId: 'v2' },
        staffing: [{ id: 'st1', positionId: null, position: null, label: 'CHEF', count: 1, startTime: '18:00', endTime: '22:00', breakMinutes: 0, note: null, sortOrder: 0 }],
        openShifts: [],
        shifts: [{ id: 'sh1', staffId: 's9', staff: { firstName: 'JANE', lastName: 'DOE' }, position: null, date: new Date('2026-11-26T00:00:00Z'), startTime: '18:00', endTime: '22:00', breakMinutes: 0, tag: null, status: 'PUBLISHED' }],
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/event-roster?start=2026-11-26&end=2026-11-26'))
    const body = await res.json()
    const event = body.events[0]
    expect(event).toMatchObject({ id: 'e-shared', title: 'SOURCE EVENT', sharedRoom: true })
    expect(event.feedId).toBeNull()
    for (const key of ['description', 'location', 'uid', 'pdfPath', 'pdfUrl', 'staffing', 'openShifts', 'shifts']) {
      expect(event).not.toHaveProperty(key)
    }
  })

  it('exposes ivvyBookingId on own and shared-room IVVY sessions (#376/#456)', async () => {
    const row = (overrides: Record<string, unknown>) => ({
      id: 'e1',
      venueId: 'v1',
      feedId: null,
      areaId: 'a1',
      title: 'SMITH WEDDING',
      description: null,
      location: 'Ballroom',
      source: 'IVVY',
      uid: 'ivvy-session-55-900',
      startsAt: new Date('2026-11-26T18:00:00Z'),
      endsAt: new Date('2026-11-26T23:00:00Z'),
      allDay: false,
      pax: 80,
      pdfPath: null,
      pdfUrl: null,
      floorPlanSlug: null,
      floorPlanName: null,
      feed: { areaId: 'a1' },
      area: { venueId: 'v1' },
      staffing: [],
      openShifts: [],
      shifts: [],
      ...overrides,
    })
    prisma.area.findMany.mockResolvedValue([
      { id: 'a1', name: 'BALLROOM', colour: null, capacity: 100, venueId: 'v1', floorPlan: null },
      { id: 'a2', name: 'SHARED ROOM', colour: null, capacity: 40, venueId: 'v2', floorPlan: null },
    ])
    prisma.calendarEvent.findMany.mockResolvedValue([
      row({ id: 'ce-own', uid: 'ivvy-session-55-900' }),
      row({ id: 'ce-blockout', uid: 'ivvy-blockout-3', title: 'BLOCKED — MAINTENANCE' }),
      row({
        id: 'ce-foreign',
        venueId: 'v2',
        areaId: 'a2',
        uid: 'ivvy-session-77-902',
        feed: { areaId: 'a2' },
        area: { venueId: 'v2' },
      }),
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/event-roster?start=2026-11-26&end=2026-11-26'))
    const body = await res.json()
    const byId = Object.fromEntries(
      (body.events as Array<{ id: string }>).map((event) => [event.id, event]),
    )
    expect(byId['ce-own']).toMatchObject({ ivvyBookingId: 55, blockout: false })
    expect(byId['ce-blockout']).toMatchObject({ ivvyBookingId: null, blockout: true })
    // #456: ivvyBookingId survives shared-room redaction so the BEO button works.
    expect(byId['ce-foreign']).toMatchObject({ sharedRoom: true, ivvyBookingId: 77 })
    expect(byId['ce-foreign']).not.toHaveProperty('uid')
  })
})
