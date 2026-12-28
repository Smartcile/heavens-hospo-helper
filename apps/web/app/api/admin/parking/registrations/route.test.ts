import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, staffFindUnique, registrationFindMany, venueFindUnique } = vi.hoisted(
  () => ({
    getServerSession: vi.fn(),
    staffFindUnique: vi.fn(),
    registrationFindMany: vi.fn(),
    venueFindUnique: vi.fn(),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
    parkingRegistration: { findMany: registrationFindMany },
    venue: { findUnique: venueFindUnique },
  },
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
import { GET } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/registrations${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(ADMIN)
  staffFindUnique.mockResolvedValue(mockFullStaffAccess())
  registrationFindMany.mockResolvedValue([])
  venueFindUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/parking/registrations', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
  })

  it('forbids a restricted manager before reading registrations', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await GET(req())).status).toBe(403)
    expect(staffFindUnique).toHaveBeenCalled()
    expect(registrationFindMany).not.toHaveBeenCalled()
    expect(venueFindUnique).not.toHaveBeenCalled()
  })

  it('lets an unrestricted manager read registrations', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockFullStaffAccess())

    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(registrationFindMany).toHaveBeenCalled()
  })
})
