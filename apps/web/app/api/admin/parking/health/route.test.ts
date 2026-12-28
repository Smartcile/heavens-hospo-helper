import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  staffFindUnique,
  parkingConfigFindUnique,
  runParkingHealthCheck,
  parkingHealthForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffFindUnique: vi.fn(),
  parkingConfigFindUnique: vi.fn(),
  runParkingHealthCheck: vi.fn(),
  parkingHealthForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
    parkingConfig: { findUnique: parkingConfigFindUnique },
  },
}))
vi.mock('@/lib/parking-health.server', () => ({
  runParkingHealthCheck,
  parkingHealthForVenue,
}))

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
import { POST } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(body: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/admin/parking/health', {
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
  getServerSession.mockResolvedValue(ADMIN)
  staffFindUnique.mockResolvedValue(mockFullStaffAccess())
  parkingConfigFindUnique.mockResolvedValue({ id: 'c1', enabled: true, deletedAt: null })
  runParkingHealthCheck.mockResolvedValue({ message: 'FORM READY' })
  parkingHealthForVenue.mockResolvedValue({ ok: true, stale: false, message: 'FORM READY' })
})

describe('POST /api/admin/parking/health', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req())).status).toBe(401)
  })

  it('forbids a restricted manager before running the check', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await POST(req())).status).toBe(403)
    expect(staffFindUnique).toHaveBeenCalled()
    expect(parkingConfigFindUnique).not.toHaveBeenCalled()
    expect(runParkingHealthCheck).not.toHaveBeenCalled()
  })
})
