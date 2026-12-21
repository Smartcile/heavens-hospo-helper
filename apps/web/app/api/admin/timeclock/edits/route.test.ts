import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    timeClockEdit: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { GET } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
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
