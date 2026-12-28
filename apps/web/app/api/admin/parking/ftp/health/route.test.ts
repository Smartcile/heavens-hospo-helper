import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  staffFindUnique,
  runFtpHealthCheck,
  runFtpHealthChecksForVenue,
  ftpHealthForVenue,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffFindUnique: vi.fn(),
  runFtpHealthCheck: vi.fn(),
  runFtpHealthChecksForVenue: vi.fn(),
  ftpHealthForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { staff: { findUnique: staffFindUnique } } }))
vi.mock('@/lib/ftp-health.server', () => ({ runFtpHealthCheck, runFtpHealthChecksForVenue }))
vi.mock('@/lib/ftp-health-state.server', () => ({ ftpHealthForVenue }))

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

function req(body: Record<string, unknown> = { mode: 'BROWSER' }) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/health', {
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
  runFtpHealthChecksForVenue.mockResolvedValue([])
  runFtpHealthCheck.mockResolvedValue(null)
  ftpHealthForVenue.mockResolvedValue({ ok: true, stale: false, message: 'OK' })
})

describe('POST /api/admin/parking/ftp/health', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req())).status).toBe(401)
  })

  it('forbids a restricted manager before running any check', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await POST(req())).status).toBe(403)
    expect(staffFindUnique).toHaveBeenCalled()
    expect(runFtpHealthChecksForVenue).not.toHaveBeenCalled()
    expect(runFtpHealthCheck).not.toHaveBeenCalled()
  })

  it('lets an unrestricted manager run a browser check', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockFullStaffAccess())

    const res = await POST(req())
    expect(res.status).toBe(200)
    expect(runFtpHealthChecksForVenue).toHaveBeenCalledWith({
      venueId: 'v1',
      mode: 'BROWSER',
      force: true,
    })
  })
})
