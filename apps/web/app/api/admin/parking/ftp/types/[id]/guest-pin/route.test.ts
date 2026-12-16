import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  findFirst,
  update,
  hashAdminPin,
  generateAdminPin,
  encryptSecret,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  hashAdminPin: vi.fn(),
  generateAdminPin: vi.fn(),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { ftpParkingType: { findFirst, update } },
}))
vi.mock('@/lib/ftp-credentials.server', () => ({ hashAdminPin, generateAdminPin }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))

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

function req(body: Record<string, unknown> = {}) {
  return new NextRequest(
    'http://localhost/api/admin/parking/ftp/types/t1/guest-pin',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  getServerSession.mockResolvedValue({ user: { role: 'ADMIN' } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  findFirst.mockResolvedValue({ id: 't1' })
  update.mockResolvedValue({})
  hashAdminPin.mockResolvedValue('hashed')
  generateAdminPin.mockReturnValue('654321')
})

describe('POST /api/admin/parking/ftp/types/[id]/guest-pin', () => {
  it('is admin only', async () => {
    getServerSession.mockResolvedValue({ user: { role: 'MANAGER' } })
    expect((await POST(req({ generate: true }), { params: { id: 't1' } })).status).toBe(403)
  })

  it('404s for another venue', async () => {
    findFirst.mockResolvedValue(null)
    expect((await POST(req({ generate: true }), { params: { id: 't1' } })).status).toBe(404)
  })

  it('rejects a blank PIN instead of silently generating', async () => {
    const res = await POST(req(), { params: { id: 't1' } })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'ENTER A PIN OR PRESS GENERATE' })
    expect(update).not.toHaveBeenCalled()
  })

  it('sets a supplied PIN as hash + encrypted copy', async () => {
    const res = await POST(req({ pin: '1234' }), { params: { id: 't1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pin: '1234', hint: '34' })
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    expect(update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: {
        guestEntryPinHash: 'hashed',
        guestEntryPinHint: '34',
        guestEntryPinEncrypted: 'v1:encrypted',
      },
    })
  })

  it('generates a PIN only when asked', async () => {
    const res = await POST(req({ generate: true }), { params: { id: 't1' } })
    expect(res.status).toBe(200)
    expect(generateAdminPin).toHaveBeenCalledWith(6)
    expect(encryptSecret).toHaveBeenCalledWith('654321')
  })
})
