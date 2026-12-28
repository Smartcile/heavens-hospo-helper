import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    calendarEvent: { findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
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

import { GET } from '@/app/api/admin/calendar-events/route'

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
})

describe('GET /api/admin/calendar-events union read', () => {
  it('lists the venue’s events and events in rooms shared into it', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/calendar-events'))
    expect(res.status).toBe(200)
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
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
        },
      }),
    )
  })
})
