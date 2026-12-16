import { beforeEach, describe, expect, it, vi } from 'vitest'

const { typeFindMany, typeUpdate, healthCreate, transaction, checkVpermitBrowser, claimWithVpermit } =
  vi.hoisted(() => ({
    typeFindMany: vi.fn(),
    typeUpdate: vi.fn(),
    healthCreate: vi.fn(),
    transaction: vi.fn(),
    checkVpermitBrowser: vi.fn(),
    claimWithVpermit: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    ftpParkingType: { findMany: typeFindMany, findFirst: vi.fn(), update: typeUpdate },
    parkingHealthCheck: { create: healthCreate },
    $transaction: transaction,
  },
}))
vi.mock('./vpermit.server', () => ({ checkVpermitBrowser, claimWithVpermit }))

import { runFtpHealthChecks } from './ftp-health.server'

beforeEach(() => {
  vi.clearAllMocks()
  typeFindMany.mockResolvedValue([])
})

describe('runFtpHealthChecks (#424)', () => {
  it('probes only active types on live owning venues (never a shared receiver)', async () => {
    await runFtpHealthChecks({ now: new Date('2026-12-01T00:00:00Z') })
    expect(typeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          deletedAt: null,
          venue: { deletedAt: null, isActive: true, sharedFtpVenueId: null },
        },
      }),
    )
  })
})
