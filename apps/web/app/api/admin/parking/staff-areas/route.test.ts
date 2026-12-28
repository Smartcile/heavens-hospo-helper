import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staffParkingArea: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    staffParkingPlate: { groupBy: vi.fn() },
    staffParkingPlateRequest: { groupBy: vi.fn() },
    staff: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}
import { GET, POST } from './route'

const MANAGER = { user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/staff-areas${query}`)
}

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/parking/staff-areas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(MANAGER)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffParkingArea.findMany.mockResolvedValue([
    { id: 'a1', name: 'BACK LOT', notes: null, isActive: true, sortOrder: 0 },
    { id: 'a2', name: 'BASEMENT', notes: 'LEVEL 1', isActive: false, sortOrder: 1 },
  ])
  prisma.staffParkingPlate.groupBy.mockResolvedValue([
    { staffParkingAreaId: 'a1', _count: { _all: 3 } },
  ])
  prisma.staffParkingPlateRequest.groupBy.mockResolvedValue([
    { staffParkingAreaId: 'a1', _count: { _all: 2 } },
  ])
  prisma.staffParkingArea.findFirst.mockResolvedValue(null)
  prisma.staffParkingArea.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'a3', ...data }),
  )
  prisma.staffParkingArea.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'a1', ...data }),
  )
})

describe('GET /api/admin/parking/staff-areas', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('forbids a restricted manager', async () => {
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    expect((await GET(get())).status).toBe(403)
    expect(prisma.staffParkingArea.findMany).not.toHaveBeenCalled()
  })

  it('lists the live areas with active and pending counts', async () => {
    const body = await (await GET(get())).json()
    expect(prisma.staffParkingArea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    expect(body.areas).toEqual([
      {
        id: 'a1',
        name: 'BACK LOT',
        notes: null,
        isActive: true,
        sortOrder: 0,
        plateCount: 3,
        pendingCount: 2,
      },
      {
        id: 'a2',
        name: 'BASEMENT',
        notes: 'LEVEL 1',
        isActive: false,
        sortOrder: 1,
        plateCount: 0,
        pendingCount: 0,
      },
    ])
  })
})

describe('POST /api/admin/parking/staff-areas', () => {
  it('422s a blank name', async () => {
    expect((await POST(post({ name: '   ' }))).status).toBe(422)
    expect(prisma.staffParkingArea.create).not.toHaveBeenCalled()
  })

  it('409s a live duplicate name', async () => {
    prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a1', deletedAt: null })
    expect((await POST(post({ name: 'back lot' }))).status).toBe(409)
  })

  it('revives a soft-deleted name instead of duplicating it', async () => {
    prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a1', deletedAt: new Date() })
    const res = await POST(post({ name: 'back lot', notes: 'rear' }))
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: expect.objectContaining({
        name: 'BACK LOT',
        notes: 'rear',
        isActive: true,
        deletedAt: null,
      }),
    })
    expect(prisma.staffParkingArea.create).not.toHaveBeenCalled()
  })

  it('creates an uppercased area', async () => {
    const res = await POST(post({ name: ' side yard ', notes: 'far corner', sortOrder: 4 }))
    expect(res.status).toBe(201)
    expect(prisma.staffParkingArea.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'SIDE YARD',
        notes: 'far corner',
        isActive: true,
        sortOrder: 4,
      },
    })
  })
})
