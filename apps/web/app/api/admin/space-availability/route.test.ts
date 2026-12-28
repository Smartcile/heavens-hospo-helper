import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccess } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    area: { findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    booking: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))

import { GET } from '@/app/api/admin/space-availability/route'

function request(date = '2026-11-26'): NextRequest {
  return new NextRequest(`http://localhost/api/admin/space-availability?venueId=v1&date=${date}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.area.findMany.mockResolvedValue([
    { id: 'a1', name: 'FUNCTION ROOM', colour: null, venueId: 'v2', sortOrder: 0 },
  ])
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
})

describe('GET /api/admin/space-availability', () => {
  it('merges events + bookings per room and uses the union room predicate', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      { id: 'e1', title: 'WEDDING', areaId: 'a1', startsAt: new Date('2026-11-26T17:00:00Z'), endsAt: new Date('2026-11-26T23:00:00Z'), allDay: false, pax: 80, source: 'MANUAL' },
    ])
    prisma.booking.findMany.mockResolvedValue([
      { id: 'b1', venueId: 'v1', contactName: 'SMITH', areaId: 'a1', date: new Date('2026-11-26T00:00:00Z'), startTime: '18:00', endTime: '20:00', partySize: 6, status: 'CONFIRMED', source: 'PHONE', calendarEventId: null },
    ])

    const res = await GET(request())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.rooms[0].items.map((i: { kind: string }) => i.kind)).toEqual(['EVENT', 'BOOKING'])
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: [
                { venueId: 'v1' },
                expect.objectContaining({
                  area: expect.objectContaining({
                    OR: expect.arrayContaining([
                      { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
                    ]),
                  }),
                }),
              ],
            }),
          ]),
        }),
      }),
    )
  })

  it('treats a missing end as open-ended (began yesterday still shows today)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      { id: 'e1', title: 'HOLD', areaId: 'a1', startsAt: new Date('2026-11-25T09:00:00Z'), endsAt: null, allDay: false, pax: null, source: 'MANUAL' },
    ])
    const res = await GET(request())
    const body = await res.json()
    expect(body.rooms[0].items).toHaveLength(1)
    const where = prisma.calendarEvent.findMany.mock.calls[0][0].where
    expect(where.AND[0].OR).toContainEqual({ endsAt: null, startsAt: { lt: new Date('2026-11-27T00:00:00Z') } })
  })

  it('masks booking contact names without bookings.bookings.view', async () => {
    canAccess.mockResolvedValue(false)
    prisma.booking.findMany.mockResolvedValue([
      { id: 'b1', venueId: 'v1', contactName: 'SMITH', areaId: 'a1', date: new Date('2026-11-26T00:00:00Z'), startTime: '18:00', endTime: '20:00', partySize: 6, status: 'CONFIRMED', source: 'PHONE', calendarEventId: null },
    ])
    const res = await GET(request())
    const body = await res.json()
    expect(body.rooms[0].items[0].title).toBe('RESERVED')
  })

  it('masks a booking contact name in a room owned by another venue (#321)', async () => {
    canAccess.mockResolvedValue(true)
    prisma.area.findMany.mockResolvedValue([
      { id: 'a1', name: 'SHARED ROOM', colour: null, venueId: 'v2', sortOrder: 0 },
    ])
    prisma.booking.findMany.mockResolvedValue([
      { id: 'b1', venueId: 'v2', contactName: 'SMITH', areaId: 'a1', date: new Date('2026-11-26T00:00:00Z'), startTime: '18:00', endTime: '20:00', partySize: 6, status: 'CONFIRMED', source: 'PHONE', calendarEventId: null },
    ])
    const res = await GET(request())
    const body = await res.json()
    const booking = body.rooms[0].items.find((i: { kind: string }) => i.kind === 'BOOKING')
    expect(booking.title).toBe('RESERVED')
  })

  it("exposes a combined room's component names on its lane", async () => {
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        name: 'RESTAURANT',
        colour: null,
        venueId: 'v1',
        sortOrder: 0,
        components: [
          { componentArea: { name: 'MAIN DINING' } },
          { componentArea: { name: 'BAR' } },
        ],
      },
    ])
    const res = await GET(request())
    const body = await res.json()
    expect(body.rooms[0].components).toEqual(['MAIN DINING', 'BAR'])
  })
})
