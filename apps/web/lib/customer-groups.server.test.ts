import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
    ftpParkingType: { findFirst: vi.fn() },
    customerGroup: { findFirst: vi.fn(), update: vi.fn() },
    member: { upsert: vi.fn(), updateMany: vi.fn() },
    customerMembership: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import { validateParkingTypeLink } from './customer-groups.server'
import { syncCustomerGroupToParking } from './customer-group-parking.server'

const SOURCE = {
  id: 'SRC',
  name: 'SOURCE VENUE',
  timezone: 'Pacific/Auckland',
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
  prisma.venue.findFirst.mockImplementation(async ({ where }: { where?: { id?: string } }) => {
    if (where?.id === 'REC') return RECEIVER
    if (where?.id === 'SRC') return SOURCE
    return null
  })
  prisma.ftpParkingType.findFirst.mockResolvedValue({ id: 't1' })
  prisma.customerGroup.findFirst.mockResolvedValue({
    id: 'g1',
    venueId: 'SRC',
    parkingTypeId: 't1',
    deletedAt: null,
  })
  prisma.customerMembership.findMany.mockResolvedValue([])
  prisma.member.upsert.mockResolvedValue({})
  prisma.member.updateMany.mockResolvedValue({ count: 0 })
})

describe('customer-group parking sharing guards (#424)', () => {
  it('rejects linking a parking type on a shared receiver with a 409 shared message', async () => {
    const result = await validateParkingTypeLink('REC', 't1')
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: 'SHARED FROM SOURCE VENUE - MANAGE FREE THE PARKING IN SOURCE VENUE',
    })
    expect(prisma.ftpParkingType.findFirst).not.toHaveBeenCalled()
  })

  it('keeps the owner flow intact (no pointer)', async () => {
    const own = { ...SOURCE, id: 'OWN', sharedFtpVenueId: null, sharedFtpVenue: null }
    prisma.venue.findFirst.mockResolvedValue(own)
    prisma.customerGroup.findFirst.mockResolvedValue(null)
    await expect(validateParkingTypeLink('OWN', 't1')).resolves.toEqual({ ok: true })
    expect(prisma.ftpParkingType.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1', venueId: 'OWN', deletedAt: null } }),
    )
  })

  it('syncCustomerGroupToParking writes nothing on a shared receiver', async () => {
    const result = await syncCustomerGroupToParking('REC', 'g1')
    expect(result).toEqual({
      linked: false,
      parkingTypeId: null,
      synced: 0,
      deactivated: 0,
      skipped: 0,
    })
    expect(prisma.member.upsert).not.toHaveBeenCalled()
    expect(prisma.member.updateMany).not.toHaveBeenCalled()
    expect(prisma.customerGroup.findFirst).not.toHaveBeenCalled()
  })
})
