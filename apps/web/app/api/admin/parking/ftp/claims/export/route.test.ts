import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, staffFindUnique, claimFindMany } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffFindUnique: vi.fn(),
  claimFindMany: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
    ftpClaim: { findMany: claimFindMany },
    venue: { findUnique: vi.fn().mockResolvedValue({ timezone: 'Pacific/Auckland' }) },
  },
}))
vi.mock('@/lib/ftp-claims.server', () => ({ ftpClaimWhere: vi.fn(() => ({})) }))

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

const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/ftp/claims/export${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(MANAGER)
  staffFindUnique.mockResolvedValue(mockFullStaffAccess())
  claimFindMany.mockResolvedValue([])
})

describe('GET /api/admin/parking/ftp/claims/export', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
  })

  it('forbids a restricted manager before reading the plate log', async () => {
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())
    expect((await GET(req())).status).toBe(403)
    expect(staffFindUnique).toHaveBeenCalled()
    expect(claimFindMany).not.toHaveBeenCalled()
  })
})
