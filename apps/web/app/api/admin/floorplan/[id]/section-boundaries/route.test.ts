import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, getAccessibleVenueIds } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    sectionBoundary: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ getAccessibleVenueIds }))

import { GET } from './route'

const params = { params: { id: 'plan-1' } }
const getReq = () => new NextRequest('http://localhost/api/admin/floorplan/plan-1/section-boundaries')

const managerSession = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const BOUNDARY = {
  id: 'sb1',
  shape: 'RECTANGLE',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  vertices: null,
  sectionId: 'sec1',
  zIndex: 0,
  section: { name: 'BAR' },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(managerSession)
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1'])
  prisma.floorPlan.findFirst.mockResolvedValue({ venueId: 'v1' })
  prisma.sectionBoundary.findMany.mockResolvedValue([BOUNDARY])
})

describe('GET /api/admin/floorplan/[id]/section-boundaries — venue scope (#318)', () => {
  it('rejects an unauthenticated request', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('honours the permission guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }) as never)
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.floorPlan.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)

    expect((await GET(getReq(), params)).status).toBe(404)
    expect(prisma.sectionBoundary.findMany).not.toHaveBeenCalled()
  })

  it('blocks a manager reading another venue’s boundaries', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ venueId: 'v2' })

    expect((await GET(getReq(), params)).status).toBe(403)
    expect(prisma.sectionBoundary.findMany).not.toHaveBeenCalled()
  })

  it('returns the boundaries for a plan in the session’s venue', async () => {
    const res = await GET(getReq(), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'sb1',
        shape: 'RECTANGLE',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        vertices: null,
        sectionId: 'sec1',
        sectionName: 'BAR',
        zIndex: 0,
      },
    ])
  })
})
