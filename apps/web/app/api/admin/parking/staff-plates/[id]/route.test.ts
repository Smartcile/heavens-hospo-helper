import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staffParkingPlate: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    staffParkingPlateRequest: { findFirst: vi.fn() },
    staffParkingArea: { findUnique: vi.fn() },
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
import { PATCH } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const PLATE = {
  id: 'p1',
  venueId: 'v1',
  staffId: 's1',
  plate: 'ABC123',
  status: 'ACTIVE',
  staffParkingAreaId: 'a1',
  deletedAt: null,
}
const AREA = { id: 'a2', venueId: 'v1', isActive: true, deletedAt: null }

function call(body: Record<string, unknown>) {
  const req = new NextRequest('http://localhost/api/admin/parking/staff-plates/p1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return PATCH(req, { params: { id: 'p1' } })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(MANAGER)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffParkingPlate.findUnique.mockResolvedValue(PLATE)
  prisma.staffParkingPlate.findFirst.mockResolvedValue(null)
  prisma.staffParkingPlateRequest.findFirst.mockResolvedValue(null)
  prisma.staffParkingArea.findUnique.mockResolvedValue(AREA)
  prisma.staffParkingPlate.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...PLATE, ...data }),
  )
})

describe('PATCH /api/admin/parking/staff-plates/[id] — entered tick', () => {
  it('404s an unknown plate', async () => {
    prisma.staffParkingPlate.findUnique.mockResolvedValue(null)
    expect((await call({ enteredInSystem: true })).status).toBe(404)
  })

  it('blocks another venue', async () => {
    prisma.staffParkingPlate.findUnique.mockResolvedValue({ ...PLATE, venueId: 'v2' })
    expect((await call({ enteredInSystem: true })).status).toBe(403)
  })

  it('marks a plate entered', async () => {
    const res = await call({ enteredInSystem: true })
    expect(res.status).toBe(200)
    expect(prisma.staffParkingPlate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ enteredInSystem: true, enteredById: 'm1' }),
      }),
    )
  })

  it('requires an explicit enteredInSystem for the tick path', async () => {
    const res = await call({})
    expect(res.status).toBe(422)
    expect(prisma.staffParkingPlate.update).not.toHaveBeenCalled()
  })

  it('422s an explicit but empty or invalid area value instead of ticking', async () => {
    expect((await call({ staffParkingAreaId: '' })).status).toBe(422)
    expect((await call({ staffParkingAreaId: null })).status).toBe(422)
    expect((await call({ staffParkingAreaId: 42 })).status).toBe(422)
    expect(prisma.staffParkingPlate.update).not.toHaveBeenCalled()
    expect(prisma.staffParkingArea.findUnique).not.toHaveBeenCalled()
  })

  it('clears the entered stamp', async () => {
    await call({ enteredInSystem: false })
    const data = prisma.staffParkingPlate.update.mock.calls[0][0].data
    expect(data.enteredInSystem).toBe(false)
    expect(data.enteredAt).toBeNull()
    expect(data.enteredById).toBeNull()
  })
})

describe('PATCH /api/admin/parking/staff-plates/[id] — MOVE', () => {
  it('moves the plate and leaves status / entered stamps alone', async () => {
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(200)
    expect(prisma.staffParkingPlate.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { staffParkingAreaId: 'a2' },
    })
  })

  it('422s the area the plate is already in', async () => {
    prisma.staffParkingPlate.findUnique.mockResolvedValue({ ...PLATE, staffParkingAreaId: 'a2' })
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('ALREADY IN THAT AREA')
    expect(prisma.staffParkingPlate.update).not.toHaveBeenCalled()
  })

  it('409s when the plate is already active or pending in the target area', async () => {
    prisma.staffParkingPlate.findFirst.mockResolvedValue({ id: 'duplicate' })
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(409)
    expect(prisma.staffParkingPlate.update).not.toHaveBeenCalled()
  })

  it('409s when a pending request holds the plate in the target area', async () => {
    prisma.staffParkingPlateRequest.findFirst.mockResolvedValue({ id: 'r1' })
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(409)
  })

  it('404s a cross-venue area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, venueId: 'v2' })
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(404)
    expect(prisma.staffParkingPlate.update).not.toHaveBeenCalled()
  })

  it('422s an inactive area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, isActive: false })
    const res = await call({ staffParkingAreaId: 'a2' })
    expect(res.status).toBe(422)
  })
})
