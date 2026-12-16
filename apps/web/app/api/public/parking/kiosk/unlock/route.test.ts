import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, createKioskSession, setKioskCookie, hashKioskCode } = vi.hoisted(() => ({
  prisma: {
    ftpSettings: { findFirst: vi.fn() },
    parkingConfig: { findUnique: vi.fn() },
    ftpParkingType: { count: vi.fn() },
    venue: { findFirst: vi.fn() },
  },
  createKioskSession: vi.fn(),
  setKioskCookie: vi.fn(),
  hashKioskCode: vi.fn((code: string) => `hash:${code}`),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/parking-kiosk.server', () => ({
  createKioskSession,
  setKioskCookie,
  hashKioskCode,
}))

import { POST } from './route'

let ipCounter = 0

function req(body: Record<string, unknown>, query = '') {
  ipCounter += 1
  return new NextRequest(`http://localhost/api/public/parking/kiosk/unlock${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `10.0.0.${ipCounter}`,
    },
    body: JSON.stringify(body),
  })
}

function ownerVenue(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: id.toUpperCase(),
    timezone: 'Pacific/Auckland',
    isActive: true,
    deletedAt: null,
    sharingEnabled: false,
    sharingScopes: null,
    sharedFtpVenueId: null,
    ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.ftpSettings.findFirst.mockResolvedValue({
    venueId: 'v1',
    kioskCodeHash: 'hash:ABC123',
  })
  prisma.parkingConfig.findUnique.mockResolvedValue({
    enabled: true,
    carparkId: 19,
    deletedAt: null,
  })
  prisma.ftpParkingType.count.mockResolvedValue(0)
  createKioskSession.mockResolvedValue('token')
})

describe('POST /api/public/parking/kiosk/unlock', () => {
  it('rejects a short code', async () => {
    const res = await POST(req({ code: 'ABC' }))
    expect(res.status).toBe(422)
  })

  it('rejects a wrong code', async () => {
    prisma.ftpSettings.findFirst.mockResolvedValue(null)
    const res = await POST(req({ code: 'WRONG9' }))
    expect(res.status).toBe(401)
    expect(setKioskCookie).not.toHaveBeenCalled()
  })

  it('refuses when guest parking is not enabled', async () => {
    prisma.parkingConfig.findUnique.mockResolvedValue(null)
    const res = await POST(req({ code: 'ABC123' }))
    expect(res.status).toBe(400)
  })

  it('sets the kiosk cookie on success', async () => {
    const res = await POST(req({ code: 'abc-123' }))
    expect(res.status).toBe(200)
    expect(createKioskSession).toHaveBeenCalledWith({
      venueId: 'v1',
      codeHash: 'hash:ABC123',
    })
    expect(setKioskCookie).toHaveBeenCalledWith('token')
  })

  it('matches only owning live venue rows when no venue param is given (#424)', async () => {
    await POST(req({ code: 'ABC123' }))
    expect(prisma.ftpSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kioskCodeHash: 'hash:ABC123',
          venue: { deletedAt: null, isActive: true, sharedFtpVenueId: null },
        }),
      }),
    )
  })

  it('unlocks a shared receiver against the source code but stores the consumer venue in the cookie (#424)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: ownerVenue('SRC', {
        name: 'SOURCE',
        sharingEnabled: true,
        sharingScopes: { ftp: true },
      }),
    })
    prisma.ftpSettings.findFirst.mockResolvedValue({
      venueId: 'SRC',
      kioskCodeHash: 'hash:ABC123',
    })

    const res = await POST(req({ code: 'ABC123' }, '?venue=REC'))
    expect(res.status).toBe(200)
    expect(prisma.ftpSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'SRC' }),
      }),
    )
    expect(prisma.parkingConfig.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'SRC' } }),
    )
    expect(createKioskSession).toHaveBeenCalledWith({
      venueId: 'REC',
      codeHash: 'hash:ABC123',
    })
  })

  it('fails closed when the shared receiver link is revoked or broken (#424)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: ownerVenue('SRC', {
        sharingEnabled: true,
        sharingScopes: { ftp: false },
      }),
    })
    const res = await POST(req({ code: 'ABC123' }, '?venue=REC'))
    expect(res.status).toBe(401)
    expect(prisma.ftpSettings.findFirst).not.toHaveBeenCalled()
    expect(setKioskCookie).not.toHaveBeenCalled()
  })

  it('rotating the source kiosk code invalidates a receiver cookie (hash mismatch) (#424)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      id: 'REC',
      name: 'RECEIVER',
      timezone: 'Pacific/Auckland',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
      sharedFtpVenueId: 'SRC',
      sharedFtpVenue: ownerVenue('SRC', {
        name: 'SOURCE',
        sharingEnabled: true,
        sharingScopes: { ftp: true },
      }),
    })
    prisma.ftpSettings.findFirst.mockResolvedValue(null)
    const res = await POST(req({ code: 'NEWCODE' }, '?venue=REC'))
    expect(res.status).toBe(401)
    expect(prisma.ftpSettings.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'SRC',
          kioskCodeHash: 'hash:NEWCODE',
        }),
      }),
    )
  })
})
