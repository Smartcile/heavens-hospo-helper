import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { getWorkerSession, parkingHealthForVenue, prisma } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  parkingHealthForVenue: vi.fn(),
  prisma: {
    venue: { findFirst: vi.fn() },
    parkingConfig: { findUnique: vi.fn() },
    ftpSettings: { findUnique: vi.fn() },
  },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/parking-health.server', () => ({ parkingHealthForVenue }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET } from './route'

const OWN = {
  id: 'v1',
  name: 'VENUE ONE',
  timezone: 'Pacific/Auckland',
  isActive: true,
  deletedAt: null,
  sharingEnabled: false,
  sharingScopes: null,
  sharedFtpVenueId: null,
}

const SOURCE = {
  id: 'SRC',
  name: 'SOURCE VENUE',
  timezone: 'Australia/Sydney',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { ftp: true },
  sharedFtpVenueId: null,
}

const RECEIVER = {
  id: 'REC',
  name: 'RECEIVER VENUE',
  timezone: 'Pacific/Auckland',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: null,
  sharedFtpVenueId: 'SRC',
  sharedFtpVenue: SOURCE,
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  prisma.venue.findFirst.mockResolvedValue(OWN)
  prisma.parkingConfig.findUnique.mockResolvedValue({ enabled: true, deletedAt: null })
  prisma.ftpSettings.findUnique.mockResolvedValue({ staffParkingEnabled: false, deletedAt: null })
  parkingHealthForVenue.mockResolvedValue({ ok: true, stale: false, message: 'FORM READY' })
})

describe('GET /api/worker/parking/access', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('returns enabled + health for an owning venue with sharedFrom null', async () => {
    const body = await (await GET()).json()
    expect(body).toEqual({
      enabled: true,
      staffParkingEnabled: false,
      health: { ok: true, stale: false, message: 'FORM READY' },
      sharedFrom: null,
    })
    expect(prisma.parkingConfig.findUnique).toHaveBeenCalledWith({
      where: { venueId: 'v1' },
      select: { enabled: true, deletedAt: true },
    })
  })

  it('resolves a shared receiver at the source venue and returns sharedFrom (#424)', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'REC', role: 'STAFF' })
    prisma.venue.findFirst.mockResolvedValue(RECEIVER)
    prisma.ftpSettings.findUnique.mockResolvedValue({
      staffParkingEnabled: true,
      deletedAt: null,
    })

    const body = await (await GET()).json()
    expect(body).toMatchObject({
      enabled: true,
      staffParkingEnabled: true,
      sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
    })
    expect(prisma.parkingConfig.findUnique).toHaveBeenCalledWith({
      where: { venueId: 'SRC' },
      select: { enabled: true, deletedAt: true },
    })
    expect(prisma.ftpSettings.findUnique).toHaveBeenCalledWith({
      where: { venueId: 'SRC' },
      select: { staffParkingEnabled: true, deletedAt: true },
    })
    expect(parkingHealthForVenue).toHaveBeenCalledWith('SRC')
  })

  it('fails closed and hides the tile when the shared link is broken (#424)', async () => {
    getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'REC', role: 'STAFF' })
    prisma.venue.findFirst.mockResolvedValue({
      ...RECEIVER,
      sharedFtpVenue: { ...SOURCE, isActive: false },
    })

    const body = await (await GET()).json()
    expect(body).toEqual({
      enabled: false,
      staffParkingEnabled: false,
      health: null,
      sharedFrom: null,
    })
    expect(prisma.parkingConfig.findUnique).not.toHaveBeenCalled()
    expect(parkingHealthForVenue).not.toHaveBeenCalled()
  })
})
