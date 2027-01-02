import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    purchaseOrder: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { GET } from './route'

const getReq = () =>
  ({
    nextUrl: { searchParams: new URLSearchParams() },
  } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.purchaseOrder.findFirst.mockResolvedValue({ id: 'po1', lines: [] })
})

describe('GET /api/admin/purchase-orders/[id]', () => {
  it('loads item unit, UOM and density metadata on each PO line', async () => {
    const res = await GET(getReq(), { params: { id: 'po1' } })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ id: 'po1', lines: [] })

    const call = prisma.purchaseOrder.findFirst.mock.calls[0][0]
    const lineInclude = call.include.lines.include
    const uomSelect = { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true }
    expect(lineInclude.uom).toEqual({ select: uomSelect })
    expect(lineInclude.inventoryItem.select).toMatchObject({
      id: true,
      name: true,
      unit: true,
      densityGramsPerMl: true,
      weightPerUnitGrams: true,
      countingUnit: { select: uomSelect },
      orderingUnit: { select: uomSelect },
    })
  })
})
