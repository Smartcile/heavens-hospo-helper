import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  menuItemFindMany: vi.fn(),
  inventoryFindUnique: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    menuItem: { findMany: mocks.menuItemFindMany },
    inventoryItem: { findUnique: mocks.inventoryFindUnique },
  },
}))

import { computeSwiftPosConsumption } from './swiftpos-consumption.server'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('computeSwiftPosConsumption ambiguous codes', () => {
  it('reports duplicate-code sales in errors and never draws them down', async () => {
    mocks.menuItemFindMany.mockResolvedValue([
      { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'TAP ASAHI', serves: [] },
      { id: 'm2', name: 'ASAHI JUG', swiftPosId: 'tap asahi', serves: [] },
    ])

    const result = await computeSwiftPosConsumption('v1', [
      { inventoryCode: 'TAP ASAHI', label: 'Asahi', qty: 3, gross: 30, net: 0 },
    ])

    expect(result.errors).toContain(
      'TAP ASAHI — 2 PRODUCTS SHARE THIS SWIFTPOS CODE (NOT DRAWN DOWN)',
    )
    expect(result.matchedQty).toBe(0)
    expect(result.drawdown).toEqual([])
    expect(result.unmatched).toEqual([])
    expect(mocks.inventoryFindUnique).not.toHaveBeenCalled()
  })
})
