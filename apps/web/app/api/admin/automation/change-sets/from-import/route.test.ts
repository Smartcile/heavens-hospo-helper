import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, prisma, tx } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    supplier: { findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
    supplierInvoice: { findFirst: vi.fn(), create: vi.fn() },
    supplierItemCode: { upsert: vi.fn() },
    supplierItemAlias: { upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  tx: {
    automationChangeSet: { create: vi.fn() },
    automationAuditEvent: { create: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

const PREVIEW = {
  venueId: 'v1',
  supplierId: 'sup1',
  purchaseOrderId: null,
  fileUrl: '/api/upload/invoice.pdf',
  header: {
    invoiceNumber: 'INV-42',
    invoiceDate: '2026-11-30',
    dueDate: '2026-12-14',
    currency: 'NZD',
  },
  lines: [
    {
      description: 'FLOUR 25KG',
      supplierSku: 'FLOUR25',
      qty: 2,
      unitPrice: 10,
      inventoryItemId: 'i1',
      purchaseOrderLineId: null,
    },
    {
      description: 'MYSTERY THING',
      supplierSku: null,
      qty: 1,
      unitPrice: 5,
      inventoryItemId: null,
      purchaseOrderLineId: null,
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } })
  guardAccess.mockResolvedValue(null)
  prisma.supplier.findFirst.mockResolvedValue({ id: 'sup1', name: 'ACME FOODS' })
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
  prisma.purchaseOrder.findFirst.mockResolvedValue(null)
  prisma.supplierInvoice.findFirst.mockResolvedValue(null)
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  tx.automationChangeSet.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'cs1',
    ...data,
    changes: [{ id: 'ch1', ...(data.changes as { create: Record<string, unknown>[] }).create[0] }],
  }))
  tx.automationAuditEvent.create.mockResolvedValue({ id: 'a1' })
})

describe('POST /api/admin/automation/change-sets/from-import', () => {
  it('requires the create grant and writes nothing when denied', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(req(PREVIEW))
    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('stores one SUPPLIER_INVOICE CREATE change per invoice and no domain records', async () => {
    const res = await POST(req(PREVIEW))
    expect(res.status).toBe(201)

    const body = await res.json()
    expect(body.changeSet.id).toBe('cs1')

    const data = tx.automationChangeSet.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      status: 'PENDING_APPROVAL',
      source: 'MANUAL_IMPORT',
      title: 'MANUAL IMPORT — ACME FOODS INV-42',
    })
    expect(data.summary).toMatchObject({
      supplierId: 'sup1',
      supplierName: 'ACME FOODS',
      number: 'INV-42',
      lineCount: 2,
      subtotal: 25,
      gst: 3.75,
      total: 28.75,
    })

    const changes = data.changes.create
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      venueId: 'v1',
      targetKind: 'SUPPLIER_INVOICE',
      action: 'CREATE',
      externalKey: 'invoice:SUP1:INV-42',
      status: 'PENDING',
    })
    expect(changes[0].afterJson).toMatchObject({
      supplierId: 'sup1',
      number: 'INV-42',
      pricesIncludeTax: false,
      total: 28.75,
      lines: [
        expect.objectContaining({ inventoryItemId: 'i1', matchStatus: 'MATCHED', qty: 2 }),
        expect.objectContaining({ inventoryItemId: null, matchStatus: 'UNMATCHED', qty: 1 }),
      ],
    })

    expect(tx.automationAuditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'CHANGE_SET_CREATED',
        changeSetId: 'cs1',
        changeId: 'ch1',
        note: 'SAVED FROM MANUAL INVOICE IMPORT',
      }),
    })

    // The bridge must never create or update a domain record.
    expect(prisma.supplierInvoice.create).not.toHaveBeenCalled()
    expect(prisma.supplierItemCode.upsert).not.toHaveBeenCalled()
    expect(prisma.supplierItemAlias.upsert).not.toHaveBeenCalled()
  })

  it('stores pricesIncludeTax and inclusive totals in the approved after-state', async () => {
    const res = await POST(req({ ...PREVIEW, pricesIncludeTax: true }))
    expect(res.status).toBe(201)

    const data = tx.automationChangeSet.create.mock.calls[0][0].data
    expect(data.summary).toMatchObject({
      subtotal: 21.74,
      gst: 3.26,
      total: 25,
    })
    expect(data.changes.create[0].afterJson).toMatchObject({
      pricesIncludeTax: true,
      subtotal: 21.74,
      gst: 3.26,
      total: 25,
    })
  })

  it('locks a manager to their own venue and scopes the supplier lookup', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await POST(req({ ...PREVIEW, venueId: 'v2' }))
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'sup1', venueId: 'v1' }) }),
    )
    expect(tx.automationChangeSet.create.mock.calls[0][0].data.venueId).toBe('v1')
  })

  it('rejects a supplier outside the venue', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)
    const res = await POST(req(PREVIEW))
    expect(res.status).toBe(404)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an inventory item outside the venue', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([])
    const res = await POST(req(PREVIEW))
    expect(res.status).toBe(400)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a missing invoice number', async () => {
    const res = await POST(req({ ...PREVIEW, header: { invoiceDate: '2026-11-30' } }))
    expect(res.status).toBe(400)
  })

  it('rejects an unparsable invoice or due date with a 400 instead of a 500', async () => {
    const invoice = await POST(
      req({ ...PREVIEW, header: { ...PREVIEW.header, invoiceDate: 'not-a-date' } }),
    )
    expect(invoice.status).toBe(400)
    expect(await invoice.json()).toEqual({ error: 'INVALID INVOICE DATE' })

    const due = await POST(req({ ...PREVIEW, header: { ...PREVIEW.header, dueDate: '2026-13-99' } }))
    expect(due.status).toBe(400)
    expect(await due.json()).toEqual({ error: 'INVALID DUE DATE' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('flags a likely duplicate invoice as a non-approvable exception without creating it', async () => {
    prisma.supplierInvoice.findFirst.mockResolvedValue({ id: 'existing-invoice' })
    const res = await POST(req(PREVIEW))
    expect(res.status).toBe(201)

    const data = tx.automationChangeSet.create.mock.calls[0][0].data
    expect(data.summary).toMatchObject({ possibleDuplicate: true })
    expect(data.changes.create[0]).toMatchObject({
      exceptionCode: 'POSSIBLE_DUPLICATE',
      exceptionMessage: 'INVOICE NUMBER ALREADY EXISTS',
    })
    expect(prisma.supplierInvoice.create).not.toHaveBeenCalled()
  })
})
