import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchProductSales: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    menuItem: { findMany: vi.fn() },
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

import {
  buildSalesReportPayload,
  runSwiftPosSalesReport,
  type SwiftPosSalesReportSuccess,
} from '@/lib/swiftpos-sales.server'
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
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
})

function reportSuccess(overrides: {
  sales?: ReturnType<typeof sale>[]
  partial?: boolean
  truncated?: boolean
} = {}): SwiftPosSalesReportSuccess {
  const partial = overrides.partial === true
  const truncated = overrides.truncated === true
  return {
    ok: true,
    venue: {
      id: 'v1',
      name: 'VENUE',
      swiftPosBaseUrl: 'http://swift:5080',
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: null,
    },
    results: [],
    combined: {
      sales: overrides.sales ?? [],
      groups: [],
      calls: 1,
      partial,
      truncated,
      complete: !partial && !truncated,
    },
    durationMs: 5,
  }
}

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

describe('buildSalesReportPayload — ledger category rollup (#465)', () => {
  it('adds categoryRollups from the existing item read without another vendor call', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'BAIT PACK', swiftPosId: 'BAIT', ledgerCategory: 'BAIT', serves: [] },
      { id: 'm2', name: 'PLAIN', swiftPosId: 'PLAIN', ledgerCategory: null, serves: [] },
    ])
    const payload = await buildSalesReportPayload({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-01',
      report: reportSuccess({
        sales: [sale('BAIT', 2), sale('PLAIN', 1), sale('MYSTERY', 3)],
      }),
    })

    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ ledgerCategory: true }),
      }),
    )
    const rollup = payload.categoryRollups
    expect(rollup.complete).toBe(true)
    expect(rollup.rows).toEqual([
      { ledgerCategory: 'BAIT', qty: 2, gross: 20, net: 18, productCount: 1, sharePct: 33.3 },
      {
        ledgerCategory: 'UNCATEGORISED',
        qty: 1,
        gross: 10,
        net: 9,
        productCount: 1,
        sharePct: 16.7,
      },
      {
        ledgerCategory: 'UNMATCHED',
        qty: 3,
        gross: 30,
        net: 27,
        productCount: 1,
        sharePct: 50,
      },
    ])
    expect(rollup.totals).toEqual({ qty: 6, gross: 60, net: 54, productCount: 3 })
  })

  it('marks the rollup incomplete when the report is partial or truncated', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'BAIT PACK', swiftPosId: 'BAIT', ledgerCategory: 'BAIT', serves: [] },
    ])
    const payload = await buildSalesReportPayload({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-01',
      report: reportSuccess({ sales: [sale('BAIT', 2)], truncated: true }),
    })
    expect(payload.categoryRollups.complete).toBe(false)
  })
})

describe('buildSalesReportPayload - composition rollup (#461)', () => {
  it('adds compositionRollups from the existing item read without another vendor call', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      {
        id: 'set',
        name: '3 COURSE SET MENU',
        swiftPosId: 'SET65',
        ledgerCategory: null,
        serves: [],
        optionGroups: [
          {
            id: 'g1',
            name: 'MAIN',
            minSelect: 1,
            maxSelect: 1,
            quantityBasis: 'PER_COVER',
            choices: [
              {
                id: 'c1',
                name: 'STEAK',
                menuItemId: 'steak',
                swiftPosCode: null,
                componentQty: 1,
              },
            ],
          },
        ],
      },
      { id: 'steak', name: 'STEAK', swiftPosId: 'SET-STEAK', ledgerCategory: null, serves: [], optionGroups: [] },
    ])
    const payload = await buildSalesReportPayload({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-01',
      report: reportSuccess({ sales: [sale('SET65', 2), sale('SET-STEAK', 2)] }),
    })

    expect(mocks.fetchProductSales).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ optionGroups: expect.any(Object) }),
      }),
    )
    const rollup = payload.compositionRollups
    expect(rollup.complete).toBe(true)
    expect(rollup.groups).toHaveLength(1)
    expect(rollup.groups[0]).toMatchObject({
      parentItemId: 'set',
      parentQty: 2,
      parentGross: 20,
      parentNet: 18,
    })
    expect(rollup.groups[0].groups[0].choices[0]).toMatchObject({
      choiceId: 'c1',
      targetItemId: 'steak',
      targetCode: 'SET-STEAK',
      rungQty: 2,
      expectedQty: 2,
      attributedQty: 2,
      standalone: false,
    })
  })

  it('matches a serve code and reports only the matched serve summary (#666 Phase 5)', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      {
        id: 'wine',
        name: 'FICKLE MISTRESS',
        swiftPosId: 'WINE',
        ledgerCategory: null,
        serves: [
          {
            id: 's-glass',
            method: 'WINE',
            label: 'GLASS',
            swiftPosId: 'WINE GLASS',
            qty: 150,
            uom: { name: 'ML' },
            recipe: null,
            inventoryItem: { name: 'SAUV BLANC' },
          },
          {
            id: 's-bottle',
            method: 'WINE',
            label: 'BOTTLE',
            swiftPosId: 'WINE BOTTLE',
            qty: 750,
            uom: { name: 'ML' },
            recipe: null,
            inventoryItem: { name: 'SAUV BLANC' },
          },
        ],
        optionGroups: [],
      },
    ])
    const payload = await buildSalesReportPayload({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-01',
      report: reportSuccess({ sales: [sale('WINE BOTTLE', 2)] }),
    })

    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          serves: expect.objectContaining({
            select: expect.objectContaining({ id: true, swiftPosId: true }),
          }),
        }),
      }),
    )
    expect(payload.matchedQty).toBe(2)
    expect(payload.matched).toEqual([
      {
        ...sale('WINE BOTTLE', 2),
        itemId: 'wine',
        itemName: 'FICKLE MISTRESS',
        serveId: 's-bottle',
        serveLabel: 'BOTTLE',
        serveSummary: 'BOTTLE · 750 ML',
      },
    ])
  })

  it('returns empty groups when products have no composition targets', async () => {
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'PLAIN', swiftPosId: 'PLAIN', ledgerCategory: null, serves: [] },
    ])
    const payload = await buildSalesReportPayload({
      venueId: 'v1',
      from: '2026-12-01',
      to: '2026-12-01',
      report: reportSuccess({ sales: [sale('PLAIN', 1)] }),
    })
    expect(payload.compositionRollups.groups).toEqual([])
    expect(payload.compositionRollups.complete).toBe(true)
  })
})
