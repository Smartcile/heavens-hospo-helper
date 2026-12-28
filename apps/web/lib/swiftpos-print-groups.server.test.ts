import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    swiftPosPrintGroup: { findMany: vi.fn() },
  },
  fetchPrintGroupDetails: vi.fn(),
  fetchLookups: vi.fn(),
  fetchProductFilters: vi.fn(),
  fetchProducts: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return {
    ...actual,
    fetchPrintGroupDetails: mocks.fetchPrintGroupDetails,
    fetchLookups: mocks.fetchLookups,
    fetchProductFilters: mocks.fetchProductFilters,
    fetchProducts: mocks.fetchProducts,
  }
})

import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import {
  loadDocketPrintGroupResolution,
  loadSwiftPosPrintGroupSource,
  loadVenuePrintGroups,
} from '@/lib/swiftpos-print-groups.server'

const CONNECTION = { baseUrl: 'http://swift:5080', authMode: 'NONE' as const, authToken: null }
const input = { venueId: 'A', connection: CONNECTION, fingerprint: 'http://swift:5080|NONE' }

const GROUP_ROW = {
  id: 'g-grill',
  name: 'Grill',
  swiftPosPrintGroupNumber: 1,
  sortOrder: 1,
  categories: [
    { id: 'c1', categoryKey: '#3', label: 'Mains', swiftPosCategoryNumber: 3 },
  ],
  printers: [{ printerId: 'p1' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([])
  mocks.fetchProducts.mockResolvedValue({ rows: [], total: 0, truncated: false })
  mocks.fetchLookups.mockResolvedValue({ printGroups: [] })
  mocks.fetchProductFilters.mockResolvedValue({
    categories: [],
    printGroups: [],
  })
})

describe('loadVenuePrintGroups', () => {
  it('maps rows, categories and printer ids for the venue', async () => {
    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([GROUP_ROW])
    const groups = await loadVenuePrintGroups('A')
    expect(mocks.prisma.swiftPosPrintGroup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'A', deletedAt: null } }),
    )
    expect(groups).toEqual([
      {
        id: 'g-grill',
        name: 'Grill',
        swiftPosPrintGroupNumber: 1,
        sortOrder: 1,
        categories: [
          { id: 'c1', categoryKey: '#3', label: 'Mains', swiftPosCategoryNumber: 3 },
        ],
        printerIds: ['p1'],
      },
    ])
  })
})

describe('loadDocketPrintGroupResolution', () => {
  it('returns groups + categories and skips the product catalogue when no category mapping exists', async () => {
    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([
      { ...GROUP_ROW, categories: [] },
    ])
    const resolution = await loadDocketPrintGroupResolution(input)
    expect(resolution.printGroups).toEqual([
      { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
    ])
    expect(resolution.context.categories).toEqual([])
    expect(resolution.context.products).toEqual([])
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })

  it('loads the product catalogue once when categories exist and caches it across polls', async () => {
    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([GROUP_ROW])
    mocks.fetchProducts.mockResolvedValue({
      rows: [
        {
          inventoryCode: 'STEAK',
          description: 'Steak',
          category: 'Mains',
          categoryNumber: 3,
          printGroupNumber: 1,
          printGroupName: 'Grill',
          masterGroup: '',
          masterGroupName: '',
          active: true,
          discontinued: false,
          price: 0,
        },
      ],
      total: 1,
      truncated: false,
    })

    const first = await loadDocketPrintGroupResolution(input)
    const second = await loadDocketPrintGroupResolution(input)
    expect(first.context.products).toEqual([
      { inventoryCode: 'STEAK', category: 'Mains', categoryNumber: 3 },
    ])
    expect(second.context.products).toEqual(first.context.products)
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(1)
  })

  it('fails soft on a product-catalogue error (empty products, cached for the TTL)', async () => {
    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([GROUP_ROW])
    mocks.fetchProducts.mockRejectedValue(new Error('vendor down'))

    const first = await loadDocketPrintGroupResolution(input)
    const second = await loadDocketPrintGroupResolution(input)
    expect(first.printGroups).toHaveLength(1)
    expect(first.context.products).toEqual([])
    expect(second.context.products).toEqual([])
    expect(mocks.fetchProducts).toHaveBeenCalledTimes(1)
  })

  it('fails soft on a local DB error', async () => {
    mocks.prisma.swiftPosPrintGroup.findMany.mockRejectedValue(new Error('db down'))
    const resolution = await loadDocketPrintGroupResolution(input)
    expect(resolution).toEqual({
      printGroups: [],
      context: { groups: [], categories: [], products: [] },
    })
  })
})

describe('loadSwiftPosPrintGroupSource', () => {
  it('uses GET /api/print-groups when available (§5.12)', async () => {
    mocks.fetchPrintGroupDetails.mockResolvedValue({
      printGroups: [{ printGroupNumber: 1, printGroupName: 'Main Meals', categories: [] }],
      printerMapping: { available: false, note: 'manage locally' },
    })
    const result = await loadSwiftPosPrintGroupSource(CONNECTION)
    expect(result.source).toBe('print-groups')
    expect(result.details.printGroups).toHaveLength(1)
    expect(mocks.fetchLookups).not.toHaveBeenCalled()
    expect(mocks.fetchProducts).not.toHaveBeenCalled()
  })

  it('falls back to lookups/product-filters/products on a 404 and survives a failing lookups call', async () => {
    mocks.fetchPrintGroupDetails.mockRejectedValue(new SwiftPosHttpError(404, 'not found'))
    mocks.fetchLookups.mockRejectedValue(
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error'),
    )
    mocks.fetchProductFilters.mockResolvedValue({
      categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
      printGroups: [{ printGroupNumber: 4, printGroupName: 'Pizzas' }],
    })
    mocks.fetchProducts.mockResolvedValue({
      rows: [
        {
          inventoryCode: 'PIZZA-MARG',
          description: 'Margherita',
          category: 'Pizzas',
          categoryNumber: 12,
          printGroupNumber: 4,
          printGroupName: 'Pizzas',
          masterGroup: '',
          masterGroupName: '',
          active: true,
          discontinued: false,
          price: 0,
        },
      ],
      total: 1,
      truncated: true,
    })

    const result = await loadSwiftPosPrintGroupSource(CONNECTION)
    expect(result.source).toBe('fallback')
    expect(result.truncated).toBe(true)
    expect(result.details.printGroups).toEqual([
      {
        printGroupNumber: 4,
        printGroupName: 'Pizzas',
        categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
      },
    ])
  })

  it('does not fall back on an auth failure and surfaces errors when every fallback fails', async () => {
    mocks.fetchPrintGroupDetails.mockRejectedValue(new SwiftPosHttpError(401, 'unauthorized'))
    await expect(loadSwiftPosPrintGroupSource(CONNECTION)).rejects.toBeInstanceOf(SwiftPosHttpError)
    expect(mocks.fetchLookups).not.toHaveBeenCalled()

    mocks.fetchPrintGroupDetails.mockRejectedValue(new SwiftPosHttpError(404, 'not found'))
    mocks.fetchLookups.mockRejectedValue(new SwiftPosHttpError(500, 'lookups'))
    mocks.fetchProductFilters.mockRejectedValue(new SwiftPosHttpError(500, 'filters'))
    mocks.fetchProducts.mockRejectedValue(new SwiftPosHttpError(500, 'products'))
    await expect(loadSwiftPosPrintGroupSource(CONNECTION)).rejects.toThrow('lookups')
  })
})
