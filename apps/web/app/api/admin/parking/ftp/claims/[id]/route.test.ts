import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, staffFindUnique, setFtpClaimNote } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffFindUnique: vi.fn(),
  setFtpClaimNote: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: { staff: { findUnique: staffFindUnique } } }))
vi.mock('@/lib/ftp-claims.server', () => ({ setFtpClaimNote }))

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

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function req(body: Record<string, unknown> = { note: 'FOLLOW UP' }) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/claims/c1', {
    method: 'PATCH',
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
  setFtpClaimNote.mockResolvedValue(true)
})

describe('PATCH /api/admin/parking/ftp/claims/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PATCH(req(), { params: { id: 'c1' } })).status).toBe(401)
  })

  it('forbids a restricted manager before writing the note', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockNoStaffAccess())

    expect((await PATCH(req(), { params: { id: 'c1' } })).status).toBe(403)
    expect(staffFindUnique).toHaveBeenCalled()
    expect(setFtpClaimNote).not.toHaveBeenCalled()
  })

  it('lets an unrestricted manager save a note', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    staffFindUnique.mockResolvedValue(mockFullStaffAccess())

    const res = await PATCH(req(), { params: { id: 'c1' } })
    expect(res.status).toBe(200)
    expect(setFtpClaimNote).toHaveBeenCalledWith({
      venueId: 'v1',
      claimId: 'c1',
      note: 'FOLLOW UP',
    })
  })
})
