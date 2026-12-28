import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staffParkingArea: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    staffParkingPlate: { count: vi.fn() },
    staffParkingPlateRequest: { count: vi.fn() },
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
import { DELETE, PUT } from './route'

const MANAGER = { user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
const AREA = {
  id: 'a1',
  venueId: 'v1',
  name: 'BACK LOT',
  notes: null,
  isActive: true,
  sortOrder: 0,
  deletedAt: null,
}

function call(method: 'PUT' | 'DELETE', body?: Record<string, unknown>) {
  const req = new NextRequest('http://localhost/api/admin/parking/staff-areas/a1', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  return method === 'PUT'
    ? PUT(req, { params: { id: 'a1' } })
    : DELETE(req, { params: { id: 'a1' } })
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(MANAGER)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffParkingArea.findUnique.mockResolvedValue(AREA)
  prisma.staffParkingArea.findFirst.mockResolvedValue(null)
  prisma.staffParkingArea.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ ...AREA, ...data }),
  )
  prisma.staffParkingPlate.count.mockResolvedValue(0)
  prisma.staffParkingPlateRequest.count.mockResolvedValue(0)
})

describe('PUT /api/admin/parking/staff-areas/[id]', () => {
  it('404s an unknown area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue(null)
    expect((await call('PUT', { name: 'BACK LOT' })).status).toBe(404)
  })

  it('blocks another venue', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue({ ...AREA, venueId: 'v2' })
    expect((await call('PUT', { name: 'BACK LOT' })).status).toBe(403)
  })

  it('422s a blank name', async () => {
    expect((await call('PUT', { name: '' })).status).toBe(422)
  })

  it('409s a name clash with another area', async () => {
    prisma.staffParkingArea.findFirst.mockResolvedValue({ id: 'a2' })
    expect((await call('PUT', { name: 'BASEMENT' })).status).toBe(409)
  })

  it('saves the area', async () => {
    const res = await call('PUT', {
      name: 'back lot',
      notes: 'rear',
      isActive: false,
      sortOrder: 2,
    })
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { name: 'BACK LOT', notes: 'rear', isActive: false, sortOrder: 2 },
    })
  })
})

describe('DELETE /api/admin/parking/staff-areas/[id]', () => {
  it('404s an unknown area', async () => {
    prisma.staffParkingArea.findUnique.mockResolvedValue(null)
    expect((await call('DELETE')).status).toBe(404)
  })

  it('409s while active plates or pending requests reference it', async () => {
    prisma.staffParkingPlate.count.mockResolvedValue(2)
    prisma.staffParkingPlateRequest.count.mockResolvedValue(1)
    const res = await call('DELETE')
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('MOVE OR DEACTIVATE')
    expect(prisma.staffParkingArea.update).not.toHaveBeenCalled()
    expect(prisma.staffParkingPlate.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ staffParkingAreaId: 'a1', status: 'ACTIVE' }),
      }),
    )
    expect(prisma.staffParkingPlateRequest.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ staffParkingAreaId: 'a1', status: 'PENDING' }),
      }),
    )
  })

  it('409s when only a pending request remains', async () => {
    prisma.staffParkingPlateRequest.count.mockResolvedValue(1)
    const res = await call('DELETE')
    expect(res.status).toBe(409)
    expect((await res.json()).requests).toBe(1)
    expect(prisma.staffParkingArea.update).not.toHaveBeenCalled()
  })

  it('allows deletion when only retired plates or closed requests remain', async () => {
    // The route counts ACTIVE / PENDING only, so history rows do not block.
    prisma.staffParkingPlate.count.mockResolvedValue(0)
    prisma.staffParkingPlateRequest.count.mockResolvedValue(0)
    const res = await call('DELETE')
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('soft-deletes an unused area', async () => {
    const res = await call('DELETE')
    expect(res.status).toBe(200)
    expect(prisma.staffParkingArea.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
