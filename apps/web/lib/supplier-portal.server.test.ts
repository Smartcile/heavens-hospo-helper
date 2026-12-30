import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn() },
    supplierDeliveryException: { findMany: vi.fn() },
    purchaseOrder: { findMany: vi.fn() },
    delivery: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/public-api', async () => {
  const { createHash } = await import('node:crypto')
  return {
    hashApiKey: (key: string) => createHash('sha256').update(key).digest('hex'),
  }
})

import {
  generateSupplierPortalToken,
  loadSupplierPortalPayload,
  supplierByPortalToken,
  supplierPortalLink,
} from './supplier-portal.server'

const TOKEN = 'b'.repeat(48)
const GUIDE_TOKEN = 'a'.repeat(48)

function sha256(value: string): string {
  // Same hash as the mocked hashApiKey, computed independently in the test.
  return createHash('sha256').update(value).digest('hex')
}

function d(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

const SUPPLIER_ROW = {
  id: 's1',
  name: 'BIDFOOD',
  contact: 'JO',
  email: 'orders@bidfood.co.nz',
  phone: '0800 123',
  repName: 'JANE DOE',
  repRole: 'ACCOUNT MANAGER',
  repEmail: 'jane@bidfood.co.nz',
  repPhone: '021 555',
  deliveryDays: [1, 4],
  orderingDays: [3],
  minimumDeliverySpend: 150,
  minimumOrderQty: 2.5,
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
  orderingNotes: 'CALL BEFORE 8AM',
  venue: { name: 'AKARANA WATERFRONT', timezone: 'UTC' },
  dropOffGuide: {
    title: 'BOAT SHED DELIVERY',
    status: 'PUBLISHED',
    guideType: 'SUPPLIER_INFO',
    shareEnabled: true,
    shareToken: GUIDE_TOKEN,
    deletedAt: null,
  },
  // Decoys a sloppy select/mapper could leak.
  notes: 'INTERNAL SUPPLIER NOTE',
  portalShareTokenHash: 'HASH-SECRET',
  orderingAccounts: [{ passwordEncrypted: 'v1:secret' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.supplier.findFirst.mockResolvedValue(SUPPLIER_ROW)
  prisma.supplierDeliveryException.findMany.mockResolvedValue([])
  prisma.purchaseOrder.findMany.mockResolvedValue([])
  prisma.delivery.findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('supplier portal tokens', () => {
  it('mints a 48-hex random token each time', () => {
    const a = generateSupplierPortalToken()
    const b = generateSupplierPortalToken()
    expect(a).toMatch(/^[0-9a-f]{48}$/)
    expect(b).toMatch(/^[0-9a-f]{48}$/)
    expect(a).not.toBe(b)
  })

  it('builds the /s/<token> link from APP_URL/NEXTAUTH_URL or the request origin', () => {
    vi.stubEnv('APP_URL', 'https://hospo.example.com/')
    vi.stubEnv('NEXTAUTH_URL', 'https://ignored.example.com')
    expect(supplierPortalLink(TOKEN, { url: 'http://localhost/api/admin/suppliers/s1/portal-link' })).toBe(
      `https://hospo.example.com/s/${TOKEN}`,
    )

    vi.stubEnv('APP_URL', '')
    vi.stubEnv('NEXTAUTH_URL', '')
    expect(supplierPortalLink(TOKEN, { url: 'http://localhost/api/admin/suppliers/s1/portal-link' })).toBe(
      `http://localhost/s/${TOKEN}`,
    )
  })

  it('looks up a portal token by its sha256 hash only, requiring enabled/live/active', async () => {
    prisma.supplier.findFirst.mockResolvedValue({ id: 's1', venueId: 'v1' })

    const target = await supplierByPortalToken(TOKEN)

    expect(target).toEqual({ id: 's1', venueId: 'v1' })
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: {
        portalShareTokenHash: sha256(TOKEN),
        portalShareEnabled: true,
        deletedAt: null,
        isActive: true,
      },
      select: { id: true, venueId: true },
    })
    const where = prisma.supplier.findFirst.mock.calls[0][0].where
    expect(where.portalShareTokenHash).not.toBe(TOKEN)
    expect(where.portalShareTokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('does not query the database for empty or short tokens', async () => {
    expect(await supplierByPortalToken('')).toBeNull()
    expect(await supplierByPortalToken('short')).toBeNull()
    expect(await supplierByPortalToken('x'.repeat(19))).toBeNull()
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
  })
})

describe('loadSupplierPortalPayload', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'))
  })

  it('returns null and skips related queries when the supplier is missing', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)

    expect(await loadSupplierPortalPayload('s1', 'v1')).toBeNull()
    expect(prisma.supplierDeliveryException.findMany).not.toHaveBeenCalled()
    expect(prisma.purchaseOrder.findMany).not.toHaveBeenCalled()
    expect(prisma.delivery.findMany).not.toHaveBeenCalled()
  })

  it('scopes every query to the supplier + venue, selects no internal columns, and whitelists the result', async () => {
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      {
        date: d('2026-12-25'),
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: d('2026-12-24'),
        deletedAt: null,
        note: 'INTERNAL CHRISTMAS NOTE',
        source: 'PUBLIC_HOLIDAY',
      },
    ])
    prisma.purchaseOrder.findMany.mockResolvedValue([
      {
        number: 'PO-100',
        status: 'SENT',
        orderedAt: d('2026-11-20'),
        expectedAt: d('2026-12-04'),
        createdAt: new Date('2026-11-19T10:00:00.000Z'),
        subtotal: 100,
        gst: 15,
        total: 115,
        deletedAt: null,
        notes: 'PO INTERNAL NOTE',
        lines: [
          {
            description: 'FLOUR',
            qty: 10,
            unitPrice: 5,
            lineTotal: 50,
            receivedQty: 4,
            deletedAt: null,
            uom: { name: 'KG' },
          },
        ],
      },
    ])
    prisma.delivery.findMany.mockResolvedValue([
      {
        deliveredAt: new Date('2026-11-28T10:00:00.000Z'),
        invoiceRef: 'INV-1',
        deletedAt: null,
        purchaseOrder: { number: 'PO-100', supplierId: 's1', deletedAt: null },
        items: [{ itemName: 'FLOUR', qty: 10, unit: 'KG', deletedAt: null, temp: 9 }],
        vehicleTemp: 9.9,
        vehicleVerdict: 'FAIL',
        receivedById: 'staff-secret',
        photoUrls: ['delivery-captures/secret.jpg'],
        notes: 'DELIVERY INTERNAL NOTE',
      },
      {
        deliveredAt: new Date('2026-11-29T10:00:00.000Z'),
        invoiceRef: 'INV-2',
        deletedAt: null,
        purchaseOrder: { number: 'PO-OTHER', supplierId: 'other', deletedAt: null },
        items: [],
      },
    ])

    const view = await loadSupplierPortalPayload('s1', 'v1')
    expect(view).not.toBeNull()

    // Supplier lookup: scoped + explicit whitelisted select.
    const supplierArgs = prisma.supplier.findFirst.mock.calls[0][0]
    expect(supplierArgs.where).toEqual({ id: 's1', venueId: 'v1', deletedAt: null })
    expect(Object.keys(supplierArgs.select).sort()).toEqual([
      'contact',
      'deliveryDays',
      'deliveryMethod',
      'deliveryWindowFrom',
      'deliveryWindowTo',
      'dropOffGuide',
      'email',
      'freightCharge',
      'freightFreeThreshold',
      'id',
      'leadTimeDays',
      'minimumDeliverySpend',
      'minimumOrderQty',
      'name',
      'orderCutoffDay',
      'orderCutoffTime',
      'orderingDays',
      'orderingMethods',
      'orderingNotes',
      'orderingUrl',
      'phone',
      'repEmail',
      'repName',
      'repPhone',
      'repRole',
      'venue',
    ])
    expect(supplierArgs.select).not.toHaveProperty('notes')
    expect(supplierArgs.select).not.toHaveProperty('portalShareTokenHash')
    expect(supplierArgs.select).not.toHaveProperty('orderingAccounts')

    // Exceptions: venue+supplier scoped, future range, no note/source selected.
    const exceptionArgs = prisma.supplierDeliveryException.findMany.mock.calls[0][0]
    expect(exceptionArgs.where).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      deletedAt: null,
      OR: [
        { date: { gte: d('2026-12-01'), lte: d('2027-05-30') } },
        { replacementDate: { gte: d('2026-12-01'), lte: d('2027-05-30') } },
      ],
    })
    expect(Object.keys(exceptionArgs.select).sort()).toEqual([
      'date',
      'deletedAt',
      'kind',
      'replacementDate',
      'timeFrom',
      'timeTo',
    ])
    expect(JSON.stringify(exceptionArgs)).not.toMatch(/"note"|"source"/)

    // Orders: venue+supplier scoped, safe statuses only, no notes selected.
    const orderArgs = prisma.purchaseOrder.findMany.mock.calls[0][0]
    expect(orderArgs.where).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      deletedAt: null,
      status: { in: ['SENT', 'PARTIALLY_RECEIVED', 'RECEIVED'] },
    })
    expect(orderArgs.take).toBe(20)
    expect(Object.keys(orderArgs.select).sort()).toEqual([
      'createdAt',
      'deletedAt',
      'expectedAt',
      'gst',
      'lines',
      'number',
      'orderedAt',
      'status',
      'subtotal',
      'total',
    ])
    expect(Object.keys(orderArgs.select.lines.select).sort()).toEqual([
      'deletedAt',
      'description',
      'lineTotal',
      'qty',
      'receivedQty',
      'unitPrice',
      'uom',
    ])
    expect(JSON.stringify(orderArgs)).not.toContain('notes')

    // Deliveries: venue+supplier scoped, never name-matched, no H&S fields.
    const deliveryArgs = prisma.delivery.findMany.mock.calls[0][0]
    expect(deliveryArgs.where).toEqual({ venueId: 'v1', supplierId: 's1', deletedAt: null })
    expect(deliveryArgs.take).toBe(20)
    expect(Object.keys(deliveryArgs.select).sort()).toEqual([
      'deletedAt',
      'deliveredAt',
      'invoiceRef',
      'items',
      'purchaseOrder',
    ])
    expect(Object.keys(deliveryArgs.select.items.select).sort()).toEqual([
      'deletedAt',
      'itemName',
      'qty',
      'unit',
    ])
    expect(JSON.stringify(deliveryArgs)).not.toMatch(
      /supplierName|vehicleTemp|vehicleVerdict|receivedById|photoUrls|"notes"|temp|verdict|disposition/,
    )

    expect(view).toEqual({
      venueName: 'AKARANA WATERFRONT',
      supplier: {
        name: 'BIDFOOD',
        contact: 'JO',
        email: 'orders@bidfood.co.nz',
        phone: '0800 123',
        repName: 'JANE DOE',
        repRole: 'ACCOUNT MANAGER',
        repEmail: 'jane@bidfood.co.nz',
        repPhone: '021 555',
      },
      terms: {
        deliveryDays: [1, 4],
        orderingDays: [3],
        minimumDeliverySpend: 150,
        minimumOrderQty: 2.5,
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
        orderingNotes: 'CALL BEFORE 8AM',
      },
      exceptions: [
        {
          date: '2026-12-25',
          kind: 'NO_DELIVERY',
          timeFrom: null,
          timeTo: null,
          replacementDate: '2026-12-24',
        },
      ],
      orders: [
        {
          number: 'PO-100',
          status: 'SENT',
          orderedAt: '2026-11-20',
          expectedAt: '2026-12-04',
          createdAt: '2026-11-19',
          subtotal: 100,
          gst: 15,
          total: 115,
          lines: [
            {
              description: 'FLOUR',
              qty: 10,
              unit: 'KG',
              unitPrice: 5,
              lineTotal: 50,
              receivedQty: 4,
            },
          ],
        },
      ],
      deliveries: [
        {
          deliveredAt: '2026-11-28',
          poNumber: 'PO-100',
          invoiceRef: 'INV-1',
          items: [{ name: 'FLOUR', qty: 10, unit: 'KG' }],
        },
        {
          deliveredAt: '2026-11-29',
          poNumber: null,
          invoiceRef: 'INV-2',
          items: [],
        },
      ],
      guide: {
        title: 'BOAT SHED DELIVERY',
        url: `/g/${GUIDE_TOKEN}`,
        pdfUrl: `/api/public/guides/${GUIDE_TOKEN}/pdf`,
      },
    })

    const raw = JSON.stringify(view)
    for (const secret of [
      'INTERNAL SUPPLIER NOTE',
      'INTERNAL CHRISTMAS NOTE',
      'PUBLIC_HOLIDAY',
      'PO INTERNAL NOTE',
      'DELIVERY INTERNAL NOTE',
      'HASH-SECRET',
      'v1:secret',
      'staff-secret',
      'delivery-captures',
      'vehicleTemp',
      'vehicleVerdict',
      'receivedById',
      'photoUrls',
    ]) {
      expect(raw).not.toContain(secret)
    }
  })
})
