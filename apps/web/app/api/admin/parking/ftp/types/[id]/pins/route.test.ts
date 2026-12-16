import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, resolveScopedVenueId, findFirst, decryptSecret } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  findFirst: vi.fn(),
  decryptSecret: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma: { ftpParkingType: { findFirst } } }))
vi.mock('@/lib/secret-encryption.server', () => ({ decryptSecret }))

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

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function req(query = '') {
  return new NextRequest(`http://localhost/api/admin/parking/ftp/types/t1/pins${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue(ADMIN)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  findFirst.mockResolvedValue({
    adminPinEncrypted: 'v1:admin',
    kioskPinEncrypted: null,
    guestEntryPinEncrypted: 'v1:guest',
  })
  decryptSecret.mockImplementation((value: string | null) =>
    value === 'v1:admin' ? '123456' : value === 'v1:guest' ? '778899' : null,
  )
})

describe('GET /api/admin/parking/ftp/types/[id]/pins', () => {
  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await GET(req(), { params: { id: 't1' } })
    expect(res.status).toBe(403)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 't1' } })).status).toBe(401)
  })

  it('reveals each PIN and leaves a legacy hash-only secret null', async () => {
    resolveScopedVenueId.mockReturnValue({ venueId: 'v2' })
    const res = await GET(req('?venueId=v2'), { params: { id: 't1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      adminPin: '123456',
      kioskPin: null,
      guestEntryPin: '778899',
    })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 't1', venueId: 'v2', deletedAt: null },
      select: {
        adminPinEncrypted: true,
        kioskPinEncrypted: true,
        guestEntryPinEncrypted: true,
      },
    })
  })

  it('404s a type in another venue', async () => {
    findFirst.mockResolvedValue(null)
    const res = await GET(req(), { params: { id: 't1' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
