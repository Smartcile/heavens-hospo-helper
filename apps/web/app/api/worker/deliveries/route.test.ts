import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerProfileAllows } = vi.hoisted(() => ({
  prisma: {
    delivery: { findMany: vi.fn() },
    deliveryCapture: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    supplier: { findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerProfileAllows: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerProfileAllows }))

import { GET } from './route'

const request = {} as Parameters<typeof GET>[0]

describe('GET /api/worker/deliveries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getWorkerSession.mockResolvedValue({ staffId: 'st1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' })
    workerProfileAllows.mockResolvedValue(false)
    prisma.delivery.findMany.mockResolvedValue([])
    prisma.deliveryCapture.findMany.mockResolvedValue([])
    prisma.inventoryItem.findMany.mockResolvedValue([])
    const blankTerms = {
      deliveryDays: [],
      orderingDays: [],
      minimumDeliverySpend: null,
      minimumOrderQty: null,
      freightCharge: null,
      freightFreeThreshold: null,
      leadTimeDays: null,
      deliveryWindowFrom: null,
      deliveryWindowTo: null,
      deliveryMethod: null,
      orderCutoffDay: null,
      orderCutoffTime: null,
      orderingMethods: [],
      orderingUrl: null,
      orderingNotes: null,
    }
    prisma.supplier.findMany.mockResolvedValue([
      {
        id: 's1',
        name: 'BIDFOOD',
        deliveryDays: [1, 4],
        orderingDays: [2],
        minimumDeliverySpend: 150,
        minimumOrderQty: 5,
        freightCharge: 20,
        freightFreeThreshold: 250,
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
        orderingUrl: 'https://portal.example.com/order',
        orderingNotes: 'ORDER BEFORE 8AM',
        dropOffGuide: { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: null },
        supplierGroups: [
          {
            supplierGroup: { id: 'kg', name: 'KITCHEN', sortOrder: 1 },
          },
          {
            supplierGroup: { id: 'bar', name: 'BAR', sortOrder: 2 },
          },
        ],
      },
      {
        id: 's2',
        name: 'NEW WORLD',
        ...blankTerms,
        dropOffGuide: { id: 'g2', title: 'DRAFT DROP-OFF', status: 'DRAFT', guideType: 'SUPPLIER_INFO', deletedAt: null },
      },
      {
        id: 's3',
        name: 'OLD SUPPLIER',
        ...blankTerms,
        dropOffGuide: { id: 'g3', title: 'DELETED DROP-OFF', status: 'PUBLISHED', guideType: 'SUPPLIER_INFO', deletedAt: new Date() },
      },
      {
        id: 's5',
        name: 'RE-TYPED SUPPLIER',
        ...blankTerms,
        dropOffGuide: { id: 'g4', title: 'NOW A HOW TO', status: 'PUBLISHED', guideType: 'HOW_TO', deletedAt: null },
      },
      { id: 's4', name: 'NO GUIDE', ...blankTerms, dropOffGuide: null },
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
    expect(workerProfileAllows).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 'st1', venueId: 'v1' }),
      'worker.deliveries.contacts',
    )
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, isActive: true },
        select: expect.objectContaining({
          deliveryDays: true,
          orderingDays: true,
          minimumDeliverySpend: true,
          minimumOrderQty: true,
          freightCharge: true,
          freightFreeThreshold: true,
          leadTimeDays: true,
          deliveryWindowFrom: true,
          deliveryWindowTo: true,
          deliveryMethod: true,
          orderCutoffDay: true,
          orderCutoffTime: true,
          orderingMethods: true,
          orderingUrl: true,
          orderingNotes: true,
          dropOffGuide: { select: { id: true, title: true, status: true, guideType: true, deletedAt: true } },
          supplierGroups: {
            where: { supplierGroup: { deletedAt: null, isActive: true } },
            select: { supplierGroup: { select: { id: true, name: true, sortOrder: true } } },
          },
        }),
      }),
    )
    const select = prisma.supplier.findMany.mock.calls[0][0].select as Record<string, unknown>
    for (const forbidden of [
      'contact',
      'email',
      'phone',
      'notes',
      'repName',
      'repRole',
      'repEmail',
      'repPhone',
      'orderingAccounts',
      'credentialReveals',
      'passwordEncrypted',
    ]) {
      expect(select).not.toHaveProperty(forbidden)
    }
    expect(body.canViewSupplierContacts).toBe(false)
    const blankTerms = {
      deliveryDays: [],
      orderingDays: [],
      minimumDeliverySpend: null,
      minimumOrderQty: null,
      freightCharge: null,
      freightFreeThreshold: null,
      leadTimeDays: null,
      deliveryWindowFrom: null,
      deliveryWindowTo: null,
      deliveryMethod: null,
      orderCutoffDay: null,
      orderCutoffTime: null,
      orderingMethods: [],
      orderingUrl: null,
      orderingNotes: null,
    }
    expect(body.suppliers).toEqual([
      {
        id: 's1',
        name: 'BIDFOOD',
        deliveryDays: [1, 4],
        orderingDays: [2],
        minimumDeliverySpend: 150,
        minimumOrderQty: 5,
        freightCharge: 20,
        freightFreeThreshold: 250,
        leadTimeDays: 2,
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
        deliveryMethod: 'COURIER',
        orderCutoffDay: 2,
        orderCutoffTime: '15:00',
        orderingMethods: ['EMAIL', 'PORTAL'],
        orderingUrl: 'https://portal.example.com/order',
        orderingNotes: 'ORDER BEFORE 8AM',
        groups: [
          { id: 'kg', name: 'KITCHEN', sortOrder: 1 },
          { id: 'bar', name: 'BAR', sortOrder: 2 },
        ],
        dropOffGuide: { id: 'g1', title: 'BIDFOOD DROP-OFF', status: 'PUBLISHED' },
      },
      { id: 's2', name: 'NEW WORLD', ...blankTerms, groups: [], dropOffGuide: null },
      { id: 's3', name: 'OLD SUPPLIER', ...blankTerms, groups: [], dropOffGuide: null },
      { id: 's5', name: 'RE-TYPED SUPPLIER', ...blankTerms, groups: [], dropOffGuide: null },
      { id: 's4', name: 'NO GUIDE', ...blankTerms, groups: [], dropOffGuide: null },
    ])
    for (const supplier of body.suppliers) {
      expect(supplier).not.toHaveProperty('contact')
      expect(supplier).not.toHaveProperty('email')
      expect(supplier).not.toHaveProperty('phone')
      expect(supplier).not.toHaveProperty('notes')
      expect(supplier).not.toHaveProperty('repName')
      expect(supplier).not.toHaveProperty('repRole')
      expect(supplier).not.toHaveProperty('repEmail')
      expect(supplier).not.toHaveProperty('repPhone')
      expect(supplier).not.toHaveProperty('orderingAccounts')
      expect(supplier).not.toHaveProperty('passwordEncrypted')
    }
    expect(JSON.stringify(body)).not.toMatch(/passwordEncrypted|credentialReveals|"v1:/)
  })

  it('returns supplier contact and rep fields only when the worker has worker.deliveries.contacts', async () => {
    workerProfileAllows.mockResolvedValue(true)
    prisma.supplier.findMany.mockResolvedValue([
      {
        id: 's1',
        name: 'BIDFOOD',
        contact: 'JO',
        email: 'orders@bidfood.co.nz',
        phone: '0800 123',
        notes: 'NEVER EXPOSE',
        repName: 'JANE DOE',
        repRole: 'ACCOUNT MANAGER',
        repEmail: 'jane@bidfood.co.nz',
        repPhone: '021 555',
        deliveryDays: [1],
        orderingDays: [2],
        minimumDeliverySpend: null,
        minimumOrderQty: null,
        freightCharge: null,
        freightFreeThreshold: null,
        supplierGroups: [{ supplierGroup: { id: 'kg', name: 'KITCHEN', sortOrder: 1 } }],
        dropOffGuide: null,
      },
    ])

    const res = await GET(request)
    const body = await res.json()

    expect(res.status).toBe(200)
    const select = prisma.supplier.findMany.mock.calls[0][0].select as Record<string, unknown>
    expect(select).toMatchObject({
      contact: true,
      email: true,
      phone: true,
      repName: true,
      repRole: true,
      repEmail: true,
      repPhone: true,
    })
    expect(select).not.toHaveProperty('notes')
    expect(body.canViewSupplierContacts).toBe(true)
    expect(body.suppliers[0]).toMatchObject({
      contact: 'JO',
      email: 'orders@bidfood.co.nz',
      phone: '0800 123',
      repName: 'JANE DOE',
      repRole: 'ACCOUNT MANAGER',
      repEmail: 'jane@bidfood.co.nz',
      repPhone: '021 555',
      groups: [{ id: 'kg', name: 'KITCHEN', sortOrder: 1 }],
    })
    expect(body.suppliers[0]).not.toHaveProperty('notes')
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
