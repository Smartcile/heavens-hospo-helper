import { mockFullStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    area: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import { GET, PUT } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}
const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/ivvy/rooms${query}`)
}

function put(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/ivvy/rooms', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
  prisma.area.findMany.mockResolvedValue([
    {
      id: 'a1',
      name: 'BALLROOM',
      venueId: 'v1',
      ivvySpaceId: 7,
      colour: null,
      venue: { name: 'VENUE ONE' },
      components: [],
    },
    {
      id: 'a2',
      name: 'SHARED ROOM',
      venueId: 'v2',
      ivvySpaceId: 8,
      colour: null,
      venue: { name: 'VENUE TWO' },
      components: [],
    },
  ])
  prisma.area.update.mockReturnValue({})
  prisma.area.updateMany.mockReturnValue({})
  prisma.$transaction.mockResolvedValue([])
})

describe('GET /api/admin/ivvy/rooms', () => {
  it('lists owned and shared rooms with the owner name and read-only space map (#456)', async () => {
    const body = await (await GET(get())).json()
    expect(body.rooms).toEqual([
      {
        id: 'a1',
        name: 'BALLROOM',
        ivvySpaceId: 7,
        shared: false,
        colour: null,
        ownerVenueId: 'v1',
        ownerVenueName: 'VENUE ONE',
        components: [],
      },
      {
        id: 'a2',
        name: 'SHARED ROOM',
        // #456 narrows #353: the owner's mapped space is shown read-only so the
        // receiving venue does not re-map the room. Credentials stay owner-only.
        ivvySpaceId: 8,
        shared: true,
        colour: null,
        ownerVenueId: 'v2',
        ownerVenueName: 'VENUE TWO',
        components: [],
      },
    ])
    expect(body.spaces).toBeNull()
    expect(body.canEdit).toBe(true)
  })

  it('exposes component rooms for a combined room', async () => {
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a4',
        name: 'RESTAURANT',
        venueId: 'v1',
        ivvySpaceId: 7,
        colour: null,
        venue: { name: 'VENUE ONE' },
        components: [
          { componentArea: { id: 'c1', name: 'MAIN DINING' } },
          { componentArea: { id: 'c2', name: 'BAR' } },
        ],
      },
    ])
    const body = await (await GET(get())).json()
    expect(body.rooms).toEqual([
      {
        id: 'a4',
        name: 'RESTAURANT',
        ivvySpaceId: 7,
        shared: false,
        colour: null,
        ownerVenueId: 'v1',
        ownerVenueName: 'VENUE ONE',
        components: [
          { id: 'c1', name: 'MAIN DINING' },
          { id: 'c2', name: 'BAR' },
        ],
      },
    ])
  })
})

describe('PUT /api/admin/ivvy/rooms', () => {
  it('requires settings.integrations.manage', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess([]))
    expect((await PUT(put({ mapping: [] }))).status).toBe(403)
  })

  it('rejects duplicate ivvy spaces', async () => {
    const res = await PUT(
      put({
        mapping: [
          { areaId: 'a1', ivvySpaceId: 7 },
          { areaId: 'a3', ivvySpaceId: 7 },
        ],
      }),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('MORE THAN ONE ROOM')
  })

  it('applies only the venue-owned rooms and reports skipped shared rows', async () => {
    prisma.area.findMany.mockResolvedValue([{ id: 'a1' }])
    const body = await (
      await PUT(
        put({
          mapping: [
            { areaId: 'a1', ivvySpaceId: 7 },
            { areaId: 'a2', ivvySpaceId: null },
          ],
        }),
      )
    ).json()
    expect(body).toMatchObject({ ok: true, updated: 1, skipped: 1 })
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { ivvySpaceId: 7 },
    })
  })

  it('clears a mapping with null', async () => {
    prisma.area.findMany.mockResolvedValue([{ id: 'a1' }])
    await PUT(put({ mapping: [{ areaId: 'a1', ivvySpaceId: null }] }))
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { ivvySpaceId: null },
    })
  })

  it('supports swapping two spaces by clearing both before applying', async () => {
    prisma.area.findMany.mockResolvedValue([{ id: 'a1' }, { id: 'a2' }])
    const res = await PUT(
      put({
        mapping: [
          { areaId: 'a1', ivvySpaceId: 8 },
          { areaId: 'a2', ivvySpaceId: 7 },
        ],
      }),
    )
    expect(res.status).toBe(200)
    expect(prisma.area.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a1', 'a2'] } },
      data: { ivvySpaceId: null },
    })
    const batch = prisma.$transaction.mock.calls[0][0] as unknown[]
    expect(batch).toHaveLength(3) // clear first, then the two updates
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { ivvySpaceId: 8 },
    })
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a2' },
      data: { ivvySpaceId: 7 },
    })
  })

  it('rejects mapping a space already mapped to a visible shared room (409)', async () => {
    prisma.area.findMany
      .mockResolvedValueOnce([{ id: 'a1' }])
      .mockResolvedValueOnce([
        { name: 'SHARED ROOM', ivvySpaceId: 8, venue: { name: 'VENUE TWO' } },
      ])
    const res = await PUT(put({ mapping: [{ areaId: 'a1', ivvySpaceId: 8 }] }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(
      'SPACE #8 IS ALREADY MAPPED TO SHARED ROOM (VENUE TWO)',
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()
    const conflictWhere = prisma.area.findMany.mock.calls[1][0].where
    expect(conflictWhere).toMatchObject({
      deletedAt: null,
      ivvySpaceId: { in: [8] },
      venueId: { not: 'v1' },
    })
  })
})
