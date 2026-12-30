import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'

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
  const { createHash: create } = await import('node:crypto')
  return {
    hashApiKey: (key: string) => create('sha256').update(key).digest('hex'),
  }
})

import { GET } from './route'

const TOKEN = 'a'.repeat(48)
const NEXT_TOKEN = 'c'.repeat(48)
const GUIDE_TOKEN = 'b'.repeat(48)

function sha256(value: string): string {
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
  notes: 'INTERNAL SUPPLIER NOTE',
  portalShareTokenHash: 'HASH-SECRET',
  orderingAccounts: [{ passwordEncrypted: 'v1:secret' }],
}

let tokenHash: string | null = sha256(TOKEN)
let shareEnabled = true
let supplierActive = true
let supplierDeletedAt: Date | null = null
let supplierRow: typeof SUPPLIER_ROW | null = SUPPLIER_ROW

function request(token = TOKEN) {
  return new NextRequest(`http://localhost/api/public/suppliers/${token}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'))
  tokenHash = sha256(TOKEN)
  shareEnabled = true
  supplierActive = true
  supplierDeletedAt = null
  supplierRow = SUPPLIER_ROW

  prisma.supplier.findFirst.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) => {
      if ('portalShareTokenHash' in where) {
        if (!shareEnabled) return null
        if (where.portalShareTokenHash !== tokenHash) return null
        if (where.portalShareEnabled === true && !shareEnabled) return null
        if (where.deletedAt === null && supplierDeletedAt !== null) return null
        if (where.isActive === true && !supplierActive) return null
        return { id: 's1', venueId: 'v1' }
      }
      if (where.id === 's1' && where.venueId === 'v1' && where.deletedAt === null) {
        return supplierRow
      }
      return null
    },
  )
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
      items: [{ itemName: 'FLOUR', qty: 10, unit: 'KG', deletedAt: null, temp: 4, verdict: 'PASS' }],
      vehicleTemp: 3.2,
      vehicleVerdict: 'PASS',
      receivedById: 'staff-secret',
      photoUrls: ['delivery-captures/secret.jpg'],
      notes: 'DELIVERY INTERNAL NOTE',
    },
  ])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/public/suppliers/[token]', () => {
  it('serves the whitelisted supplier dashboard, no-store, looked up by hash', async () => {
    const res = await GET(request(), { params: { token: TOKEN } })

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const lookup = prisma.supplier.findFirst.mock.calls[0][0]
    expect(lookup.where).toEqual({
      portalShareTokenHash: sha256(TOKEN),
      portalShareEnabled: true,
      deletedAt: null,
      isActive: true,
    })
    expect(lookup.where.portalShareTokenHash).not.toBe(TOKEN)
    expect(lookup.select).toEqual({ id: true, venueId: true })
    expect(prisma.supplier.findFirst.mock.calls[1][0].where).toEqual({
      id: 's1',
      venueId: 'v1',
      deletedAt: null,
    })

    const body = await res.json()
    expect(body).toEqual({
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
      ],
      guide: {
        title: 'BOAT SHED DELIVERY',
        url: `/g/${GUIDE_TOKEN}`,
        pdfUrl: `/api/public/guides/${GUIDE_TOKEN}/pdf`,
      },
    })

    const raw = JSON.stringify(body)
    for (const forbidden of [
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
      'photoUrls',
      'portalShareTokenHash',
      'orderingAccounts',
      'passwordEncrypted',
      'notes',
      'source',
    ]) {
      expect(raw).not.toContain(forbidden)
    }
    expect(raw).not.toMatch(/"portalShareTokenHash":/)
  })

  it('404s with no-store for a short token without hitting the database', async () => {
    const res = await GET(request('short'), { params: { token: 'short' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'Not found' })
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
  })

  it('404s with no-store for an unknown token', async () => {
    tokenHash = sha256('q'.repeat(48))
    const res = await GET(request('z'.repeat(48)), { params: { token: 'z'.repeat(48) } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it.each([
    ['disabled', () => { shareEnabled = false }],
    ['revoked', () => { tokenHash = null; shareEnabled = false }],
    ['inactive supplier', () => { supplierActive = false }],
    ['deleted supplier', () => { supplierDeletedAt = d('2026-12-02') }],
  ])('404s with no-store when the link/supplier is %s', async (_label, mutate) => {
    mutate()
    const res = await GET(request(), { params: { token: TOKEN } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body).toEqual({ error: 'Not found' })
    expect(JSON.stringify(body)).not.toContain('BIDFOOD')
  })

  it('404s with no-store when the supplier row disappears between lookup and load', async () => {
    supplierRow = null
    const res = await GET(request(), { params: { token: TOKEN } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('rotating the token kills the old link and serves the new one', async () => {
    const first = await GET(request(TOKEN), { params: { token: TOKEN } })
    expect(first.status).toBe(200)

    tokenHash = sha256(NEXT_TOKEN)

    const oldRes = await GET(request(TOKEN), { params: { token: TOKEN } })
    expect(oldRes.status).toBe(404)
    expect(oldRes.headers.get('cache-control')).toBe('no-store')

    const newRes = await GET(request(NEXT_TOKEN), { params: { token: NEXT_TOKEN } })
    expect(newRes.status).toBe(200)
    expect((await newRes.json()).supplier.name).toBe('BIDFOOD')
  })
})
