import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    timeClockEdit: { findMany: vi.fn() },
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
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

import { GET } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function get(query: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/timeclock/edits${query}`, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClockEdit.findMany.mockResolvedValue([])
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/timeclock/edits', () => {
  it('refuses a manager listing another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.timeClockEdit.findMany).not.toHaveBeenCalled()
  })

  it('lists the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.timeClockEdit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ timeClock: { venueId: 'v1', deletedAt: null } }),
      }),
    )
  })

  it('lets an admin list an accessible venue', async () => {
    const res = await GET(get('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.timeClockEdit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ timeClock: { venueId: 'v2', deletedAt: null } }),
      }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await GET(get('?venueId=v9'))
    expect(res.status).toBe(403)
  })

  it('includes edits for clocks dated the viewed day in addition to edit time (#564)', async () => {
    const res = await GET(get('?venueId=v1&from=2026-12-16&to=2026-12-16'))
    expect(res.status).toBe(200)
    expect(prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: { timezone: true },
    })
    const expectedEnd = new Date('2026-12-16')
    expectedEnd.setHours(23, 59, 59, 999)
    expect(prisma.timeClockEdit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          timeClock: { venueId: 'v1', deletedAt: null },
          OR: [
            { editedAt: { gte: new Date('2026-12-16'), lte: expectedEnd } },
            {
              timeClock: {
                clockIn: {
                  // 16 Dec 00:00 NZDT = 15 Dec 11:00Z; inclusive end = 17 Dec 00:00 NZDT − 1 ms.
                  gte: new Date('2026-12-15T11:00:00.000Z'),
                  lte: new Date('2026-12-16T10:59:59.999Z'),
                },
              },
            },
          ],
        },
      }),
    )
  })

  it('adds venue and position name labels for transfer audit rows (#542)', async () => {
    prisma.timeClockEdit.findMany.mockResolvedValue([
      {
        id: 'e1',
        field: 'venueId',
        oldValue: 'v1',
        newValue: 'v2',
        editedAt: new Date('2026-12-16T00:00:00Z'),
        timeClock: { clockIn: new Date(), staff: { firstName: 'A', lastName: 'B' } },
      },
      {
        id: 'e2',
        field: 'positionId',
        oldValue: 'p1',
        newValue: 'p2',
        editedAt: new Date('2026-12-16T00:00:00Z'),
        timeClock: { clockIn: new Date(), staff: { firstName: 'A', lastName: 'B' } },
      },
      {
        id: 'e3',
        field: 'venueTransferReason',
        oldValue: null,
        newValue: 'WRONG VENUE',
        editedAt: new Date('2026-12-16T00:00:00Z'),
        timeClock: { clockIn: new Date(), staff: { firstName: 'A', lastName: 'B' } },
      },
    ])
    prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', name: 'EATERY' },
      { id: 'v2', name: 'EVENTS' },
    ])
    prisma.position.findMany.mockResolvedValue([
      { id: 'p1', name: 'BARISTA' },
      { id: 'p2', name: 'BARTENDER' },
    ])

    const res = await GET(get('?venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.venue.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['v1', 'v2'] } },
      select: { id: true, name: true },
    })
    const body = await res.json()
    expect(body[0]).toMatchObject({ oldLabel: 'EATERY', newLabel: 'EVENTS' })
    expect(body[1]).toMatchObject({ oldLabel: 'BARISTA', newLabel: 'BARTENDER' })
    expect(body[2]).not.toHaveProperty('oldLabel')
  })
})
