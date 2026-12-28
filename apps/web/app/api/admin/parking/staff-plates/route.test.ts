import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staffParkingPlateRequest: { findMany: vi.fn() },
    staffParkingPlate: { findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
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
import { GET } from './route'

const MANAGER = { user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

function get(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/staff-plates${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(MANAGER)
  prisma.staffParkingPlateRequest.findMany.mockResolvedValue([
    { id: 'r1', status: 'PENDING', plate: 'ABC123', area: { id: 'a1', name: 'BACK LOT' } },
    { id: 'r2', status: 'APPROVED', plate: 'OLD1', area: { id: 'a2', name: 'BASEMENT' } },
  ])
  prisma.staffParkingPlate.findMany.mockResolvedValue([
    {
      id: 'p1',
      status: 'ACTIVE',
      plate: 'OLD1',
      enteredInSystem: false,
      area: { id: 'a1', name: 'BACK LOT' },
    },
    {
      id: 'p2',
      status: 'ACTIVE',
      plate: 'ABC123',
      enteredInSystem: true,
      area: { id: 'a2', name: 'BASEMENT' },
    },
    {
      id: 'p3',
      status: 'RETIRED',
      plate: 'GONE1',
      enteredInSystem: true,
      area: { id: 'a1', name: 'BACK LOT' },
    },
  ])
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
})

describe('GET /api/admin/parking/staff-plates', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('returns requests, plates and counts for the manager venue', async () => {
    const body = await (await GET(get('?venueId=v9'))).json()
    expect(prisma.staffParkingPlateRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
        include: expect.objectContaining({ area: { select: { id: true, name: true } } }),
      }),
    )
    expect(body.requests[0].area).toEqual({ id: 'a1', name: 'BACK LOT' })
    expect(body.plates[0].area).toEqual({ id: 'a1', name: 'BACK LOT' })
    expect(body.counts).toEqual({ pending: 1, toEnter: 1, active: 2 })
    expect(body.timezone).toBe('Pacific/Auckland')
  })

  it('forbids a restricted manager', async () => {
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    expect((await GET(get())).status).toBe(403)
    expect(prisma.staffParkingPlateRequest.findMany).not.toHaveBeenCalled()
  })
})
