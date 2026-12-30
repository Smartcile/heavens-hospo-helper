import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  resolveScopedVenueId,
} = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findMany: vi.fn() },
    stockBalance: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  resolveScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))

import { GET } from './route'

const request = (qs = '') =>
  new NextRequest(`http://localhost/api/admin/keg-tally${qs ? `?${qs}` : ''}`)

const ITEM_ROW = {
  id: 'i1',
  name: 'ASAHI 50L',
  unit: 'EA',
  totalQty: 10,
  densityGramsPerMl: null,
  weightPerUnitGrams: null,
  kegSizeLitres: 50,
  kegBrand: 'ASAHI',
  collectionPartnerId: 'cp1',
  countingUnit: { kind: 'COUNT', conversionRatio: 1 },
  collectionPartner: { name: 'KEGSTAR', deletedAt: null },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.inventoryItem.findMany.mockResolvedValue([ITEM_ROW])
  prisma.stockBalance.findMany.mockResolvedValue([{ inventoryItemId: 'i1', qty: 4, unit: 'EA' }])
})

describe('GET /api/admin/keg-tally', () => {
  it('requires session, inventory view grant, venue scope and permission', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(request())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await GET(request('venueId=v2'))).status).toBe(403)

    resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await GET(request())).status).toBe(403)
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('loads keg-tagged live items + non-deleted balances and returns the tally', async () => {
    const res = await GET(request('venueId=v1'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, kegSizeLitres: { not: null } },
      }),
    )
    expect(prisma.stockBalance.findMany).toHaveBeenCalledWith({
      where: { inventoryItemId: { in: ['i1'] }, deletedAt: null },
      select: { inventoryItemId: true, qty: true, unit: true },
    })
    expect(body).toEqual({
      sizes: [
        {
          litres: 50,
          label: '50L',
          totalQty: 4,
          items: [
            {
              id: 'i1',
              name: 'ASAHI 50L',
              brand: 'ASAHI',
              partnerId: 'cp1',
              partnerName: 'KEGSTAR',
              qty: 4,
              unit: 'EA',
            },
          ],
        },
      ],
      grandTotal: 4,
    })
  })

  it('omits a soft-deleted collection partner name while still counting the item', async () => {
    prisma.inventoryItem.findMany.mockResolvedValueOnce([
      { ...ITEM_ROW, collectionPartner: { name: 'REMOVED PARTNER', deletedAt: new Date() } },
    ])

    const res = await GET(request('venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.sizes[0].items[0]).toMatchObject({
      id: 'i1',
      partnerId: 'cp1',
      partnerName: null,
      qty: 4,
    })
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          collectionPartner: { select: { name: true, deletedAt: true } },
        }),
      }),
    )
  })

  it('returns an empty tally without querying balances when there are no kegs', async () => {
    prisma.inventoryItem.findMany.mockResolvedValueOnce([])

    const res = await GET(request())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sizes: [], grandTotal: 0 })
    expect(prisma.stockBalance.findMany).not.toHaveBeenCalled()
  })
})
