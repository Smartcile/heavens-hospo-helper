import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: {
    delivery: { findMany: vi.fn() },
    deliveryCapture: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    supplier: { findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { GET } from './route'

const request = {} as Parameters<typeof GET>[0]

describe('GET /api/worker/deliveries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue({ staffId: 'st1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' })
    prisma.delivery.findMany.mockResolvedValue([])
    prisma.deliveryCapture.findMany.mockResolvedValue([])
    prisma.inventoryItem.findMany.mockResolvedValue([])
    prisma.supplier.findMany.mockResolvedValue([
      {
        id: 's1',
        name: 'BIDFOOD',
        dropOffGuide: { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: null },
      },
      {
        id: 's2',
        name: 'NEW WORLD',
        dropOffGuide: { id: 'g2', title: 'DRAFT DROP-OFF', status: 'DRAFT', guideType: 'SUPPLIER_INFO', deletedAt: null },
      },
      {
        id: 's3',
        name: 'OLD SUPPLIER',
        dropOffGuide: { id: 'g3', title: 'DELETED DROP-OFF', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: new Date() },
      },
      {
        id: 's5',
        name: 'RE-TYPED SUPPLIER',
        dropOffGuide: { id: 'g4', title: 'NOW A HOW TO', status: 'PUBLISHED', guideType: 'HOW_TO', deletedAt: null },
      },
      { id: 's4', name: 'NO GUIDE', dropOffGuide: null },
    ])
  })

  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)

    const res = await GET(request)

    expect(res.status).toBe(401)
    expect(prisma.supplier.findMany).not.toHaveBeenCalled()
  })

  it('returns only PUBLISHED, live drop-off guides to the phone', async () => {
    const res = await GET(request)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, isActive: true },
        select: expect.objectContaining({
          dropOffGuide: { select: { id: true, title: true, status: true, guideType: true, deletedAt: true } },
        }),
      }),
    )
    expect(body.suppliers).toEqual([
      { id: 's1', name: 'BIDFOOD', dropOffGuide: { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED' } },
      { id: 's2', name: 'NEW WORLD', dropOffGuide: null },
      { id: 's3', name: 'OLD SUPPLIER', dropOffGuide: null },
      { id: 's5', name: 'RE-TYPED SUPPLIER', dropOffGuide: null },
      { id: 's4', name: 'NO GUIDE', dropOffGuide: null },
    ])
  })

  it('returns PENDING captures without their private storage paths', async () => {
    prisma.deliveryCapture.findMany.mockResolvedValue([
      {
        id: 'c1',
        capturedAt: '2026-12-15T02:00:00.000Z',
        supplierName: 'BIDFOOD',
        supplier: { id: 's1', name: 'BIDFOOD' },
        staff: { id: 'st1', firstName: 'ALEX', lastName: 'CHEN' },
        note: 'THREE BOXES',
        status: 'PENDING',
        photoUrls: ['delivery-captures/v1/2026-12-15/a.jpg', 'delivery-captures/v1/2026-12-15/b.jpg'],
      },
    ])

    const body = await (await GET(request)).json()

    expect(prisma.deliveryCapture.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', status: 'PENDING', deletedAt: null } }),
    )
    expect(body.captures).toHaveLength(1)
    expect(body.captures[0].photoCount).toBe(2)
    expect(body.captures[0].photoUrls).toBeUndefined()
  })

  it('returns deliveries with a photo count, never the private storage paths', async () => {
    prisma.delivery.findMany.mockResolvedValue([
      {
        id: 'd1',
        supplierName: 'BIDFOOD',
        deliveredAt: '2026-12-15T02:00:00.000Z',
        photoUrls: ['delivery-captures/v1/2026-12-15/a.jpg'],
        items: [],
      },
    ])

    const body = await (await GET(request)).json()

    expect(body.deliveries).toHaveLength(1)
    expect(body.deliveries[0].photoCount).toBe(1)
    expect(body.deliveries[0].photoUrls).toBeUndefined()
  })
})
