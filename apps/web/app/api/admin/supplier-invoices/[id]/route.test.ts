import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    supplierInvoice: { findFirst: vi.fn(), update: vi.fn() },
    supplierInvoiceLine: { updateMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
    purchaseOrderLine: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    deliveryItem: { findMany: vi.fn() },
    unitOfMeasure: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { DELETE, GET, PUT } from './route'

interface InvoiceFixture {
  id: string
  venueId: string
  supplierId: string
  number: string
  invoiceDate: Date | null
  dueDate: Date | null
  status: string
  subtotal: number
  gst: number
  total: number
  pricesIncludeTax?: boolean
  currency: string
  notes: string | null
  purchaseOrderId: string | null
  purchaseOrder?: Record<string, unknown> | null
  lines: Record<string, unknown>[]
  deliveries?: Record<string, unknown>[]
}

let invoiceRecord: InvoiceFixture | null = null
let duplicateRecord: { id: string; deletedAt: Date | null } | null = null
let inventoryRows: { id: string }[] = [{ id: 'i1' }]
let poRows: { id: string }[] = [{ id: 'po1' }, { id: 'po2' }]
let poLineRowsByPo: Record<string, { id: string; qty: number; unitPrice: number }[]> = {}
let deliveryItemRows: { id: string }[] = [{ id: 'di1' }]
let uomRows: { id: string }[] = [{ id: 'u1' }]

function makeInvoice(overrides: Partial<InvoiceFixture> = {}): InvoiceFixture {
  return {
    id: 'inv1',
    venueId: 'v1',
    supplierId: 's1',
    number: 'INV-1',
    invoiceDate: new Date('2026-11-01T00:00:00.000Z'),
    dueDate: null,
    status: 'MATCHED',
    subtotal: 20,
    gst: 3,
    total: 23,
    pricesIncludeTax: false,
    currency: 'NZD',
    notes: null,
    purchaseOrderId: null,
    lines: [
      {
        id: 'l1',
        inventoryItemId: 'i1',
        supplierSku: 'SKU1',
        description: 'APPLES',
        qty: 2,
        uomId: null,
        unitPrice: 10,
        lineTotal: 20,
        matchStatus: 'MATCHED',
        purchaseOrderLineId: null,
        deliveryItemId: null,
      },
    ],
    deliveries: [],
    ...overrides,
  }
}

function getReq(id = 'inv1', query = '?venueId=v1') {
  return new NextRequest(`http://localhost/api/admin/supplier-invoices/${id}${query}`)
}

function putReq(body: unknown, id = 'inv1') {
  return new NextRequest(`http://localhost/api/admin/supplier-invoices/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function delReq(query = '?venueId=v1', id = 'inv1') {
  return new NextRequest(`http://localhost/api/admin/supplier-invoices/${id}${query}`, {
    method: 'DELETE',
  })
}

const params = (id = 'inv1') => ({ params: { id } })

beforeEach(() => {
  vi.clearAllMocks()
  invoiceRecord = makeInvoice()
  duplicateRecord = null
  inventoryRows = [{ id: 'i1' }]
  poRows = [{ id: 'po1' }, { id: 'po2' }]
  poLineRowsByPo = {
    po1: [{ id: 'pl1', qty: 2, unitPrice: 10 }],
    po2: [{ id: 'pl2', qty: 5, unitPrice: 4 }],
  }
  deliveryItemRows = [{ id: 'di1' }]
  uomRows = [{ id: 'u1' }]

  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)

  prisma.supplierInvoice.findFirst.mockImplementation(
    async (args: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const where = args?.where ?? {}
      const select = args?.select ?? {}
      if ('supplierId' in where && 'number' in where) return duplicateRecord
      if ('status' in select && 'id' in select && Object.keys(select).length === 2) {
        return invoiceRecord ? { id: invoiceRecord.id, status: invoiceRecord.status } : null
      }
      return invoiceRecord
    },
  )
  prisma.supplierInvoice.update.mockResolvedValue({})
  prisma.supplierInvoiceLine.updateMany.mockResolvedValue({ count: 0 })
  prisma.supplierInvoiceLine.update.mockResolvedValue({})
  prisma.supplierInvoiceLine.create.mockResolvedValue({})
  prisma.purchaseOrder.findFirst.mockImplementation(
    async (args: { where?: Record<string, unknown> }) => {
      const id = String(args?.where?.id ?? '')
      return poRows.find((po) => po.id === id) ?? null
    },
  )
  prisma.purchaseOrderLine.findMany.mockImplementation(
    async (args: { where?: Record<string, unknown> }) =>
      poLineRowsByPo[String(args?.where?.purchaseOrderId ?? '')] ?? [],
  )
  prisma.inventoryItem.findMany.mockImplementation(async () => inventoryRows)
  prisma.deliveryItem.findMany.mockImplementation(async () => deliveryItemRows)
  prisma.unitOfMeasure.findMany.mockImplementation(async () => uomRows)
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') return (arg as (tx: typeof prisma) => unknown)(prisma)
    return Promise.all(arg as Promise<unknown>[])
  })
})

describe('GET /api/admin/supplier-invoices/[id]', () => {
  it('returns 401 without a session and 403 without the view grant', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq(), params())).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await GET(getReq(), params())
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.purchasing.view')

    staffHasPermission.mockImplementation(async (_s: string, _v: string, key: string) =>
      key !== 'ops.purchasing.view',
    )
    expect((await GET(getReq(), params())).status).toBe(403)
  })

  it('returns 404 when the invoice is missing or in another venue', async () => {
    invoiceRecord = null
    expect((await GET(getReq(), params())).status).toBe(404)
  })

  it('adds canEdit / canDelete from the live grants and keeps delivery line items', async () => {
    invoiceRecord = makeInvoice({
      deliveries: [
        {
          id: 'd1',
          deliveredAt: new Date('2026-11-02T00:00:00.000Z'),
          items: [
            { id: 'di1', itemName: 'APPLES', qty: 2, unit: 'KG', purchaseOrderLineId: 'pl1' },
          ],
        },
      ],
    })
    staffHasPermission.mockImplementation(async (_s: string, _v: string, key: string) =>
      key === 'ops.purchasing.view' || key === 'ops.purchasing.edit',
    )

    const res = await GET(getReq(), params())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(true)
    expect(body.canDelete).toBe(false)
    expect(body.deliveries[0].items[0]).toMatchObject({ id: 'di1', itemName: 'APPLES' })
    const call = prisma.supplierInvoice.findFirst.mock.calls[0][0] as {
      include: { deliveries: { select: { items: unknown } } }
    }
    expect(call.include.deliveries.select.items).toBeDefined()
  })

  it('locks a single-venue manager to their own venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    await GET(getReq('inv1', '?venueId=v2'), params())
    const call = prisma.supplierInvoice.findFirst.mock.calls[0][0] as {
      where: { venueId: string }
    }
    expect(call.where.venueId).toBe('v1')
  })

  it('returns the tax flag, line UoM/item/PO relations, orderedAt, deliveries and derived receivedDate', async () => {
    invoiceRecord = makeInvoice({
      pricesIncludeTax: true,
      purchaseOrder: {
        id: 'po1',
        number: 'PO-1',
        status: 'SENT',
        orderedAt: new Date('2026-10-30T00:00:00.000Z'),
        deliveries: [
          { id: 'pd1', deliveredAt: new Date('2026-11-03T00:00:00.000Z') },
          { id: 'pd2', deliveredAt: new Date('2026-11-04T00:00:00.000Z') },
        ],
      },
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'BEER 24X330ML',
          qty: 2,
          uomId: 'u1',
          unitPrice: 10,
          lineTotal: 20,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: null,
          uom: {
            id: 'u1',
            name: 'LITRE',
            baseUnit: 'mL',
            conversionRatio: 1000,
            kind: 'VOLUME',
          },
          inventoryItem: {
            id: 'i1',
            name: 'BEER',
            unit: 'EACH',
            countingUnit: null,
            orderingUnit: null,
            densityGramsPerMl: null,
            weightPerUnitGrams: null,
          },
          purchaseOrderLine: {
            id: 'pl1',
            qty: 5,
            receivedQty: 4,
            unitPrice: 10,
            description: 'BEER 24X330ML',
            uomId: 'u1',
          },
        },
      ],
    })

    const res = await GET(getReq(), params())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.pricesIncludeTax).toBe(true)
    expect(body.lines[0].uom).toMatchObject({ id: 'u1', name: 'LITRE' })
    expect(body.lines[0].inventoryItem).toMatchObject({ id: 'i1', unit: 'EACH' })
    expect(body.lines[0].purchaseOrderLine).toMatchObject({
      id: 'pl1',
      qty: 5,
      receivedQty: 4,
    })
    expect(body.purchaseOrder.orderedAt).toBe('2026-10-30T00:00:00.000Z')
    expect(body.purchaseOrder.deliveries).toHaveLength(2)
    expect(body.receivedDate).toBe('2026-11-04T00:00:00.000Z')

    const call = prisma.supplierInvoice.findFirst.mock.calls[0][0] as {
      include: {
        lines: { include: Record<string, { select?: Record<string, unknown> }> }
        purchaseOrder: { select: Record<string, unknown> }
      }
    }
    expect(call.include.lines.include.uom.select).toBeDefined()
    expect(call.include.lines.include.inventoryItem.select).toMatchObject({
      unit: true,
      densityGramsPerMl: true,
      weightPerUnitGrams: true,
    })
    expect(call.include.lines.include.purchaseOrderLine.select).toMatchObject({
      qty: true,
      receivedQty: true,
    })
    expect(call.include.purchaseOrder.select.orderedAt).toBe(true)
    expect(call.include.purchaseOrder.select.deliveries).toMatchObject({
      select: { id: true, deliveredAt: true },
    })
  })
})

describe('PUT /api/admin/supplier-invoices/[id]', () => {
  it('requires a session, ops.purchasing.edit and an invoice in the venue', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await PUT(putReq({ venueId: 'v1' }), params())).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await PUT(putReq({ venueId: 'v1' }), params())
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.purchasing.edit')

    staffHasPermission.mockImplementation(async (_s: string, _v: string, key: string) =>
      key !== 'ops.purchasing.edit',
    )
    expect((await PUT(putReq({ venueId: 'v1' }), params())).status).toBe(403)

    staffHasPermission.mockResolvedValue(true)
    invoiceRecord = null
    expect((await PUT(putReq({ venueId: 'v1', number: 'NEW' }), params())).status).toBe(404)
  })

  it('locks PAID and CANCELLED invoices with 409 INVOICE_LOCKED', async () => {
    for (const status of ['PAID', 'CANCELLED']) {
      invoiceRecord = makeInvoice({ status })
      const res = await PUT(putReq({ venueId: 'v1', number: 'NEW' }), params())
      const body = await res.json()
      expect(res.status).toBe(409)
      expect(body.code).toBe('INVOICE_LOCKED')
      expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()
    }
  })

  it('requires confirmApprovedEdit to edit an APPROVED invoice and demotes it after confirming', async () => {
    invoiceRecord = makeInvoice({ status: 'APPROVED' })

    const blocked = await PUT(putReq({ venueId: 'v1', number: 'INV-9' }), params())
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('APPROVED_CONFIRM_REQUIRED')
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()

    const res = await PUT(
      putReq({ venueId: 'v1', number: 'INV-9', confirmApprovedEdit: true }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { number: 'INV-9', status: 'MATCHED' },
    })
  })

  it('allows APPROVED → PAID without confirmApprovedEdit (status only)', async () => {
    invoiceRecord = makeInvoice({ status: 'APPROVED' })
    const res = await PUT(putReq({ venueId: 'v1', status: 'PAID' }), params())
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { status: 'PAID' },
    })
  })

  it('rejects a duplicate number on rename (live and soft-deleted rows)', async () => {
    duplicateRecord = { id: 'other', deletedAt: null }
    const live = await PUT(putReq({ venueId: 'v1', number: 'INV-2' }), params())
    const liveBody = await live.json()
    expect(live.status).toBe(409)
    expect(liveBody.error).toBe('INVOICE NUMBER ALREADY EXISTS')
    expect(liveBody.invoiceId).toBe('other')
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()

    duplicateRecord = { id: 'old', deletedAt: new Date('2026-01-01T00:00:00.000Z') }
    const deleted = await PUT(putReq({ venueId: 'v1', number: 'INV-2' }), params())
    const deletedBody = await deleted.json()
    expect(deleted.status).toBe(409)
    expect(deletedBody.error).toContain('DELETED')
    expect(deletedBody.invoiceId).toBeUndefined()

    duplicateRecord = null
    const same = await PUT(putReq({ venueId: 'v1', number: 'INV-1' }), params())
    expect(same.status).toBe(200)
  })

  it('maps a P2002 race from the transaction to 409', async () => {
    prisma.$transaction.mockRejectedValueOnce({ code: 'P2002' })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        number: 'INV-2',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('INVOICE NUMBER ALREADY EXISTS')
  })

  it('rejects bad dates and empty or invalid lines with 400', async () => {
    const badDate = await PUT(putReq({ venueId: 'v1', invoiceDate: 'nope' }), params())
    expect(badDate.status).toBe(400)
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()

    const badDue = await PUT(putReq({ venueId: 'v1', dueDate: '2026-02-31' }), params())
    expect(badDue.status).toBe(400)

    const emptyLines = await PUT(putReq({ venueId: 'v1', lines: [] }), params())
    expect(emptyLines.status).toBe(400)
    expect((await emptyLines.json()).error).toBe('An invoice needs at least one line')

    const badStatus = await PUT(putReq({ venueId: 'v1', status: 'BOGUS' }), params())
    expect(badStatus.status).toBe(400)

    const zeroQty = await PUT(
      putReq({
        venueId: 'v1',
        lines: [{ id: 'l1', description: 'APPLES', qty: 0, unitPrice: 10 }],
      }),
      params(),
    )
    expect(zeroQty.status).toBe(400)

    const negativePrice = await PUT(
      putReq({
        venueId: 'v1',
        lines: [{ id: 'l1', description: 'APPLES', qty: 1, unitPrice: -1 }],
      }),
      params(),
    )
    expect(negativePrice.status).toBe(400)

    const blankDescription = await PUT(
      putReq({
        venueId: 'v1',
        lines: [{ id: 'l1', description: '  ', qty: 1, unitPrice: 1 }],
      }),
      params(),
    )
    expect(blankDescription.status).toBe(400)
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()
  })

  it('rejects unknown line ids, duplicate line ids and foreign items / PO lines / receipt lines', async () => {
    const unknownLine = await PUT(
      putReq({
        venueId: 'v1',
        lines: [{ id: 'nope', description: 'APPLES', qty: 1, unitPrice: 1 }],
      }),
      params(),
    )
    expect(unknownLine.status).toBe(400)

    const duplicateLines = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          { id: 'l1', description: 'APPLES', qty: 1, unitPrice: 1 },
          { id: 'l1', description: 'APPLES', qty: 1, unitPrice: 1 },
        ],
      }),
      params(),
    )
    expect(duplicateLines.status).toBe(400)

    inventoryRows = []
    const foreignItem = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          { id: 'l1', inventoryItemId: 'i1', description: 'APPLES', qty: 1, unitPrice: 1 },
        ],
      }),
      params(),
    )
    expect(foreignItem.status).toBe(400)
    expect((await foreignItem.json()).error).toBe('An inventory item does not belong to this venue')
    inventoryRows = [{ id: 'i1' }]

    invoiceRecord = makeInvoice({ purchaseOrderId: 'po1' })
    const foreignPoLine = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 1,
            unitPrice: 1,
            purchaseOrderLineId: 'pl-for-po2',
          },
        ],
      }),
      params(),
    )
    expect(foreignPoLine.status).toBe(400)
    expect((await foreignPoLine.json()).error).toBe(
      'A purchase order line does not belong to the linked purchase order',
    )

    invoiceRecord = makeInvoice()
    deliveryItemRows = []
    const foreignDelivery = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 1,
            unitPrice: 1,
            deliveryItemId: 'di1',
          },
        ],
      }),
      params(),
    )
    expect(foreignDelivery.status).toBe(400)
    expect((await foreignDelivery.json()).error).toBe(
      'A delivery item does not belong to this venue',
    )
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()
  })

  it('rejects a uomId that is neither built-in nor in this venue', async () => {
    uomRows = []
    const res = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
            uomId: 'u-foreign',
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('A unit of measure does not belong to this venue')
    expect(prisma.unitOfMeasure.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['u-foreign'] },
        deletedAt: null,
        OR: [{ venueId: null }, { venueId: 'v1' }],
      },
      select: { id: true },
    })
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()

    uomRows = [{ id: 'u1' }]
    const ok = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
            uomId: 'u1',
          },
        ],
      }),
      params(),
    )
    expect(ok.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({ uomId: 'u1' }),
    })
  })

  it('clears stale PO-line links on existing lines when the PO changes without lines', async () => {
    invoiceRecord = makeInvoice({
      purchaseOrderId: 'po1',
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'APPLES',
          qty: 2,
          uomId: null,
          unitPrice: 10,
          lineTotal: 20,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: null,
        },
      ],
    })
    const res = await PUT(putReq({ venueId: 'v1', purchaseOrderId: 'po2' }), params())
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({
        purchaseOrderLineId: null,
        matchStatus: 'MATCHED',
        lineTotal: 20,
      }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ purchaseOrderId: 'po2' }),
    })
  })

  it('unlinking the PO without lines clears line links and re-derives unmatched status', async () => {
    invoiceRecord = makeInvoice({
      purchaseOrderId: 'po1',
      lines: [
        {
          id: 'l1',
          inventoryItemId: null,
          supplierSku: 'SKU1',
          description: 'APPLES',
          qty: 2,
          uomId: null,
          unitPrice: 10,
          lineTotal: 20,
          matchStatus: 'VARIANCE',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: null,
        },
      ],
      status: 'VARIANCE',
    })
    const res = await PUT(putReq({ venueId: 'v1', purchaseOrderId: null }), params())
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({ purchaseOrderLineId: null, matchStatus: 'UNMATCHED' }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ purchaseOrderId: null, status: 'PENDING_MATCH' }),
    })
  })

  it('re-derives line matchStatus from the item/PO link and ignores client matchStatus', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            description: 'MYSTERY THING',
            qty: 1,
            unitPrice: 3,
            matchStatus: 'MATCHED',
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({ matchStatus: 'UNMATCHED', lineTotal: 3 }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ status: 'PENDING_MATCH', subtotal: 3, gst: 0.45, total: 3.45 }),
    })
  })

  it('flags VARIANCE against the linked PO line and derives the invoice status', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        purchaseOrderId: 'po1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 11,
            purchaseOrderLineId: 'pl1',
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({
        matchStatus: 'VARIANCE',
        purchaseOrderLineId: 'pl1',
        lineTotal: 22,
      }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ status: 'VARIANCE', purchaseOrderId: 'po1' }),
    })
  })

  it('recovers to MATCHED when the edited line agrees with its PO line', async () => {
    invoiceRecord = makeInvoice({
      status: 'VARIANCE',
      purchaseOrderId: 'po1',
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'APPLES',
          qty: 2,
          uomId: null,
          unitPrice: 11,
          lineTotal: 22,
          matchStatus: 'VARIANCE',
          purchaseOrderLineId: 'pl1',
          deliveryItemId: null,
        },
      ],
    })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
            purchaseOrderLineId: 'pl1',
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ status: 'MATCHED' }),
    })
  })

  it('soft-deletes removed lines, creates new lines and recomputes totals', async () => {
    invoiceRecord = makeInvoice({
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'APPLES',
          qty: 2,
          uomId: null,
          unitPrice: 10,
          lineTotal: 20,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: null,
          deliveryItemId: null,
        },
        {
          id: 'l2',
          inventoryItemId: 'i1',
          supplierSku: null,
          description: 'FLOUR',
          qty: 1,
          uomId: null,
          unitPrice: 5,
          lineTotal: 5,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: null,
          deliveryItemId: null,
        },
      ],
      subtotal: 25,
      gst: 3.75,
      total: 28.75,
    })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        notes: 'fixed',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
          },
          { description: 'SUGAR', qty: 1, unitPrice: 5 },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['l2'] } },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.supplierInvoiceLine.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: 'inv1',
        description: 'SUGAR',
        qty: 1,
        unitPrice: 5,
        lineTotal: 5,
        matchStatus: 'UNMATCHED',
      }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({
        notes: 'fixed',
        subtotal: 25,
        gst: 3.75,
        total: 28.75,
        status: 'PENDING_MATCH',
      }),
    })
  })

  it('clears stale purchaseOrderLineId links when the linked PO changes', async () => {
    invoiceRecord = makeInvoice({ purchaseOrderId: 'po1' })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        purchaseOrderId: 'po2',
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
            purchaseOrderLineId: 'pl1',
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({ purchaseOrderLineId: null, matchStatus: 'MATCHED' }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ purchaseOrderId: 'po2' }),
    })
  })

  it('validates manual status transitions and ignores derived statuses from the client', async () => {
    invoiceRecord = makeInvoice({ status: 'MATCHED' })

    const invalid = await PUT(putReq({ venueId: 'v1', status: 'PAID' }), params())
    expect(invalid.status).toBe(409)
    expect((await invalid.json()).code).toBe('INVALID_STATUS_TRANSITION')

    const approved = await PUT(putReq({ venueId: 'v1', status: 'APPROVED' }), params())
    expect(approved.status).toBe(200)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { status: 'APPROVED' },
    })

    prisma.supplierInvoice.update.mockClear()
    const derived = await PUT(putReq({ venueId: 'v1', status: 'VARIANCE' }), params())
    expect(derived.status).toBe(200)
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()
  })

  it('recomputes stored totals from existing lines on a flag-only PUT', async () => {
    const res = await PUT(putReq({ venueId: 'v1', pricesIncludeTax: true }), params())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ canEdit: true, canDelete: true, receivedDate: null })
    expect(prisma.supplierInvoiceLine.updateMany).not.toHaveBeenCalled()
    expect(prisma.supplierInvoiceLine.update).not.toHaveBeenCalled()
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({
        pricesIncludeTax: true,
        subtotal: 17.39,
        gst: 2.61,
        total: 20,
      }),
    })
  })

  it('rejects a non-boolean pricesIncludeTax with 400', async () => {
    const res = await PUT(putReq({ venueId: 'v1', pricesIncludeTax: 'yes' }), params())
    expect(res.status).toBe(400)
    expect(prisma.supplierInvoice.update).not.toHaveBeenCalled()
  })

  it('stores inclusive totals when the flag and lines are sent together', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        pricesIncludeTax: true,
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({ unitPrice: 10, lineTotal: 20 }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({
        pricesIncludeTax: true,
        subtotal: 17.39,
        gst: 2.61,
        total: 20,
      }),
    })
  })

  it('keeps the default exclusive behaviour when the flag is absent', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        lines: [{ id: 'l1', description: 'MYSTERY', qty: 1, unitPrice: 10 }],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({ subtotal: 10, gst: 1.5, total: 11.5 }),
    })
    const updateData = prisma.supplierInvoice.update.mock.calls[0][0].data as Record<string, unknown>
    expect(updateData.pricesIncludeTax).toBeUndefined()
  })

  it('saves a full line set with uomId and flag without soft-deleting any live line', async () => {
    invoiceRecord = makeInvoice({
      lines: [
        {
          id: 'l1',
          inventoryItemId: 'i1',
          supplierSku: 'SKU1',
          description: 'APPLES',
          qty: 2,
          uomId: null,
          unitPrice: 10,
          lineTotal: 20,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: null,
          deliveryItemId: null,
        },
        {
          id: 'l2',
          inventoryItemId: 'i1',
          supplierSku: null,
          description: 'FLOUR',
          qty: 1,
          uomId: null,
          unitPrice: 5,
          lineTotal: 5,
          matchStatus: 'MATCHED',
          purchaseOrderLineId: null,
          deliveryItemId: null,
        },
      ],
      subtotal: 25,
      gst: 3.75,
      total: 28.75,
    })
    const res = await PUT(
      putReq({
        venueId: 'v1',
        pricesIncludeTax: true,
        lines: [
          {
            id: 'l1',
            inventoryItemId: 'i1',
            supplierSku: 'SKU1',
            description: 'APPLES',
            qty: 2,
            unitPrice: 10,
            matchStatus: 'MATCHED',
            purchaseOrderLineId: null,
            deliveryItemId: null,
            uomId: 'u1',
          },
          {
            id: 'l2',
            inventoryItemId: 'i1',
            supplierSku: null,
            description: 'FLOUR',
            qty: 1,
            unitPrice: 5,
            matchStatus: 'MATCHED',
            purchaseOrderLineId: null,
            deliveryItemId: null,
            uomId: null,
          },
        ],
      }),
      params(),
    )
    expect(res.status).toBe(200)
    expect(prisma.supplierInvoiceLine.updateMany).not.toHaveBeenCalled()
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledTimes(2)
    expect(prisma.supplierInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({
        uomId: 'u1',
        supplierSku: 'SKU1',
        purchaseOrderLineId: null,
        deliveryItemId: null,
      }),
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: expect.objectContaining({
        pricesIncludeTax: true,
        subtotal: 21.74,
        gst: 3.26,
        total: 25,
      }),
    })
  })

  it('locks a single-venue manager to their own venue on PUT', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    await PUT(putReq({ venueId: 'v2', number: 'INV-9' }), params())
    const call = prisma.supplierInvoice.findFirst.mock.calls[0][0] as {
      where: { venueId: string }
    }
    expect(call.where.venueId).toBe('v1')
  })
})

describe('DELETE /api/admin/supplier-invoices/[id]', () => {
  it('requires a session, the delete grant and an existing invoice', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await DELETE(delReq(), params())).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await DELETE(delReq(), params())
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.purchasing.delete')

    staffHasPermission.mockImplementation(async (_s: string, _v: string, key: string) =>
      key !== 'ops.purchasing.delete',
    )
    expect((await DELETE(delReq(), params())).status).toBe(403)

    staffHasPermission.mockResolvedValue(true)
    invoiceRecord = null
    expect((await DELETE(delReq(), params())).status).toBe(404)
  })

  it('blocks PAID invoices with 409 INVOICE_LOCKED', async () => {
    invoiceRecord = makeInvoice({ status: 'PAID' })
    const res = await DELETE(delReq(), params())
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('INVOICE_LOCKED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires confirmApproved=true to delete an APPROVED invoice', async () => {
    invoiceRecord = makeInvoice({ status: 'APPROVED' })
    const blocked = await DELETE(delReq(), params())
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('APPROVED_CONFIRM_REQUIRED')
    expect(prisma.$transaction).not.toHaveBeenCalled()

    const allowed = await DELETE(delReq('?venueId=v1&confirmApproved=true'), params())
    expect(allowed.status).toBe(200)
    expect(prisma.supplierInvoiceLine.updateMany).toHaveBeenCalledWith({
      where: { invoiceId: 'inv1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('soft-deletes the lines and the invoice', async () => {
    invoiceRecord = makeInvoice({ status: 'MATCHED' })
    const res = await DELETE(delReq(), params())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.supplierInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
