import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    area: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    areaVenue: { create: vi.fn() },
    floorPlan: { findMany: vi.fn(), findFirst: vi.fn() },
    calendarFeed: { findMany: vi.fn(), create: vi.fn() },
    venue: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { GET, POST } from '@/app/api/admin/areas/route'

const session = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const adminSession = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue(session)
  prisma.area.findMany.mockResolvedValue([])
  prisma.floorPlan.findMany.mockResolvedValue([])
  prisma.calendarFeed.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'VENUE' }])
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('GET /api/admin/areas', () => {
  it('reads the owner rooms plus rooms shared into the active venue', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/areas?venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: null,
          OR: [
            { venueId: { in: ['v1'] } },
            { venueLinks: { some: { venueId: { in: ['v1'] }, deletedAt: null } } },
          ],
        },
      }),
    )
  })

  it('exposes owner/shared metadata for the room list', async () => {
    prisma.area.findMany.mockResolvedValue([
      {
        id: 'a1',
        venueId: 'v1',
        name: 'OWN ROOM',
        colour: null,
        capacity: 10,
        floorPlanId: null,
        sortOrder: 0,
        notes: null,
        floorPlan: null,
        venue: { id: 'v1', name: 'VENUE' },
        venueLinks: [
          { venueId: 'v1', isOwner: true, venue: { id: 'v1', name: 'VENUE' } },
          { venueId: 'v2', isOwner: false, venue: { id: 'v2', name: 'OTHER' } },
        ],
        feeds: [],
      },
    ])
    const res = await GET(new NextRequest('http://localhost/api/admin/areas?venueId=v1'))
    const body = await res.json()
    expect(body.areas[0]).toMatchObject({ id: 'a1', isOwner: true })
    expect(body.areas[0].sharedWith).toEqual([{ venueId: 'v2', name: 'OTHER' }])
  })
})

describe('POST /api/admin/areas', () => {
  it('creates the owner AreaVenue link so the union read is uniform', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'NEW ROOM' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.areaVenue.create).toHaveBeenCalledWith({
      data: { areaId: 'a1', venueId: 'v1', isOwner: true },
    })
  })

  it('creates the room from an unmapped iVvy space', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst
      .mockResolvedValueOnce(null) // no live room maps the space
      .mockResolvedValueOnce(null) // no soft-deleted room holds the key
      .mockResolvedValueOnce({ sortOrder: 2 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'THE LANDING', ivvySpaceId: 113590 }),
    })
  })

  it('names the existing room when the space is already mapped', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst.mockResolvedValueOnce({ id: 'a1', name: 'THE LANDING' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('SPACE #113590 IS ALREADY MAPPED TO THE LANDING')
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('releases a soft-deleted room mapping before creating', async () => {
    getServerSession.mockResolvedValue(adminSession)
    prisma.area.findFirst
      .mockResolvedValueOnce(null) // no live room maps the space
      .mockResolvedValueOnce({ id: 'old' }) // a soft-deleted room holds the unique key
      .mockResolvedValueOnce({ sortOrder: 0 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'old' },
      data: { ivvySpaceId: null },
    })
  })

  it('rejects a non-integer iVvy space id', async () => {
    getServerSession.mockResolvedValue(adminSession)
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ROOM', ivvySpaceId: 1.5 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('IVVY SPACE IDS MUST BE WHOLE NUMBERS')
  })

  it('is ADMIN only when creating a room with an iVvy space', async () => {
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'The Landing', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('ONLY AN ADMIN CAN MAP AN IVVY SPACE')
    expect(prisma.area.create).not.toHaveBeenCalled()
  })

  it('still lets a manager create a room without an iVvy space', async () => {
    prisma.area.findFirst.mockResolvedValue({ sortOrder: -1 })
    prisma.area.create.mockResolvedValue({ id: 'a1' })
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'NEW ROOM' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(201)
    expect(prisma.area.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'NEW ROOM', ivvySpaceId: null }),
    })
  })

  it('is forbidden for a manager without access', async () => {
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const req = new NextRequest('http://localhost/api/admin/areas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ROOM', ivvySpaceId: 113590 }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(prisma.area.create).not.toHaveBeenCalled()
  })
})
