import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchProductSales: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchProductSales: mocks.fetchProductSales }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { runSwiftPosSalesReport } from '@/lib/swiftpos-sales.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'

const venue = (overrides: Record<string, unknown> = {}) => ({
  id: 'v1',
  swiftPosBaseUrl: 'http://swift:5080',
  timezone: 'Pacific/Auckland',
  swiftPosLastCheck: null,
  ...overrides,
})

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'OK',
  canProceed: true,
}

const sale = (inventoryCode: string, qty: number) => ({
  inventoryCode,
  label: inventoryCode,
  qty,
  gross: qty * 10,
  net: qty * 9,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.venue.findUnique.mockResolvedValue(venue())
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchProductSales.mockResolvedValue({ sales: [], truncated: false })
})

describe('runSwiftPosSalesReport', () => {
  it('returns the not-connected error without calling the vendor', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue({ swiftPosBaseUrl: null }))
    const result = await runSwiftPosSalesReport({ venueId: 'v1', from: '2026-11-01', to: '2026-11-02' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(400)
      expect(result.body.error).toContain('SWIFTPOS NOT CONNECTED')
    }
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('fails closed on an identity mismatch', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({ ...OK_IDENTITY, canProceed: false, message: 'NOT SWIFTDOSNET' })
    const result = await runSwiftPosSalesReport({ venueId: 'v1', from: '2026-11-01', to: '2026-11-02' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('applies the 16-combination cap before any call', async () => {
    const locations = Array.from({ length: 17 }, (_, i) => i + 1)
    const result = await runSwiftPosSalesReport({
      venueId: 'v1',
      from: '2026-11-01',
      to: '2026-11-02',
      locations,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(422)
    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
  })

  it('merges successful combinations and reports a failed one as partial', async () => {
    mocks.fetchProductSales.mockImplementation(
      (_base: string, _from: string, _to: string, filter: { location: number | null }) =>
        filter.location === 2
          ? Promise.reject(new Error('503 SQL is down'))
          : Promise.resolve({ sales: [sale('HEINEKEN', 4)], truncated: false }),
    )

    const result = await runSwiftPosSalesReport({
      venueId: 'v1',
      from: '2026-11-01',
      to: '2026-11-02',
      locations: [1, 2],
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.combined.calls).toBe(2)
      expect(result.combined.partial).toBe(true)
      expect(result.combined.complete).toBe(false)
      expect(result.combined.sales).toHaveLength(1)
      expect(result.combined.groups[1].error).toContain('503 SQL is down')
    }
  })

  it('returns a 502 with every failure when no combination succeeded', async () => {
    mocks.fetchProductSales.mockRejectedValue(new Error('connection refused'))
    const result = await runSwiftPosSalesReport({
      venueId: 'v1',
      from: '2026-11-01',
      to: '2026-11-02',
      locations: [1, 2],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(502)
      expect(result.body.error).toContain('COULD NOT REACH SWIFTDOSNET')
      expect(result.body.failures).toHaveLength(2)
    }
  })

  it('aborts the whole report on an auth failure instead of a per-location failure', async () => {
    mocks.fetchProductSales.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const result = await runSwiftPosSalesReport({
      venueId: 'v1',
      from: '2026-11-01',
      to: '2026-11-02',
      locations: [1, 2],
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(502)
      expect(result.body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
      expect(result.body.authFailed).toBe(true)
      expect(result.body.vendorCode).toBe('AUTH_INVALID')
      expect(result.body.failures).toBeUndefined()
    }
  })
})
