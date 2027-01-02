import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    supplier: { findFirst: vi.fn() },
    inventoryCategory: { findFirst: vi.fn() },
    inventoryItem: { create: vi.fn(), findMany: vi.fn() },
    inventoryItemBarcode: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    supplierItemCode: { upsert: vi.fn() },
    supplierItemAlias: { upsert: vi.fn() },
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

import { POST } from './route'

const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/supplier-invoices/import/create-product', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const BASE = {
  venueId: 'v1',
  supplierId: 's1',
  name: 'beer heineken bot heineken 24x330ml',
  categoryId: 'c1',
  unit: 'EA',
  storageType: 'AMBIENT',
  costPrice: 45.06,
  allergyInfo: 'MILK, CELERY',
  supplierSku: '29208',
  description: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.inventoryCategory.findFirst.mockResolvedValue({
    id: 'c1',
    name: 'BEER',
    tab: 'BEVERAGE',
  })
  prisma.inventoryItem.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'i-new',
      ...data,
    }),
  )
  prisma.inventoryItem.findMany.mockResolvedValue([])
  prisma.inventoryItemBarcode.findMany.mockResolvedValue([])
  prisma.inventoryItemBarcode.create.mockResolvedValue({})
  prisma.inventoryItemBarcode.update.mockResolvedValue({})
  prisma.inventoryItemBarcode.updateMany.mockResolvedValue({})
  prisma.supplierItemCode.upsert.mockResolvedValue({})
  prisma.supplierItemAlias.upsert.mockResolvedValue({})
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('POST /api/admin/supplier-invoices/import/create-product (#717)', () => {
  it('requires a session and ops.purchasing.create', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq(BASE))).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await POST(postReq(BASE))
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ops.purchasing.create',
    )
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('requires both ops.purchasing.create and ops.inventory.create at the venue', async () => {
    staffHasPermission.mockImplementation(async (_staffId: string, _venueId: string, key: string) =>
      key !== 'ops.inventory.create',
    )
    const missingInventory = await POST(postReq(BASE))
    expect(missingInventory.status).toBe(403)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()

    staffHasPermission.mockReset()
    staffHasPermission.mockImplementation(async (_staffId: string, _venueId: string, key: string) =>
      key !== 'ops.purchasing.create',
    )
    const missingPurchasing = await POST(postReq(BASE))
    expect(missingPurchasing.status).toBe(403)
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('creates the item, barcodes, supplier code and alias in one transaction (no stock write)', async () => {
    const withBarcode = { ...BASE, barcodes: [{ code: '036000291452', label: null }] }
    // findBarcodeConflicts pre-check, sync conflict check, sync existing rows, final list
    prisma.inventoryItemBarcode.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'b1', code: '0036000291452', label: null }])

    const res = await POST(postReq(withBarcode))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
        categoryId: 'c1',
        unit: 'EA',
        storageType: 'AMBIENT',
        totalQty: 0,
        defaultParLevel: 0,
        costPrice: 45.06,
        allergyInfo: 'MILK, CELERY',
        supplierId: 's1',
      },
    })
    expect(prisma.inventoryItemBarcode.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        inventoryItemId: 'i-new',
        code: '0036000291452',
        label: null,
      },
    })
    expect(prisma.supplierItemCode.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          supplierId_inventoryItemId: { supplierId: 's1', inventoryItemId: 'i-new' },
        },
        update: expect.objectContaining({
          supplierSku: '29208',
          purchasePrice: 45.06,
          deletedAt: null,
        }),
        create: expect.objectContaining({
          supplierId: 's1',
          inventoryItemId: 'i-new',
          supplierSku: '29208',
          purchasePrice: 45.06,
        }),
      }),
    )
    expect(prisma.supplierItemAlias.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          supplierId_normalisedTextKey: {
            supplierId: 's1',
            normalisedTextKey: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
          },
        },
        update: expect.objectContaining({ inventoryItemId: 'i-new', source: 'IMPORT' }),
        create: expect.objectContaining({
          supplierId: 's1',
          normalisedTextKey: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
          inventoryItemId: 'i-new',
          source: 'IMPORT',
        }),
      }),
    )

    expect(body).toEqual({
      item: {
        id: 'i-new',
        name: 'BEER HEINEKEN BOT HEINEKEN 24X330ML',
        categoryId: 'c1',
        category: { id: 'c1', name: 'BEER', tab: 'BEVERAGE' },
        unit: 'EA',
        storageType: 'AMBIENT',
        costPrice: 45.06,
        allergyInfo: 'MILK, CELERY',
        supplierId: 's1',
        densityGramsPerMl: null,
        weightPerUnitGrams: null,
        barcodes: [{ id: 'b1', code: '0036000291452', label: null }],
      },
      supplierCodeSaved: true,
      aliasSaved: true,
    })
  })

  it('defaults unit/storage and skips code/alias writes when blank', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        supplierId: 's1',
        name: 'MYSTERY THING',
        categoryId: 'c1',
        costPrice: '',
        supplierSku: ' ',
        description: '   ',
        barcodes: [],
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        unit: 'EA',
        storageType: 'AMBIENT',
        costPrice: null,
        allergyInfo: null,
      }),
    })
    expect(prisma.supplierItemCode.upsert).not.toHaveBeenCalled()
    expect(prisma.supplierItemAlias.upsert).not.toHaveBeenCalled()
    expect(body.supplierCodeSaved).toBe(false)
    expect(body.aliasSaved).toBe(false)
  })

  it('returns 400 for invalid or missing fields', async () => {
    const bad: Record<string, unknown>[] = [
      { ...BASE, supplierId: '' },
      { ...BASE, name: '   ' },
      { ...BASE, name: 'X'.repeat(121) },
      { ...BASE, categoryId: '' },
      { ...BASE, storageType: 'WARM' },
      { ...BASE, unit: 'U'.repeat(21) },
      { ...BASE, allergyInfo: 'A'.repeat(201) },
      { ...BASE, costPrice: -1 },
      { ...BASE, costPrice: 'not a price' },
      { ...BASE, barcodes: 'nope' },
      { ...BASE, barcodes: [{ code: 'ABC\u00e9' }] },
      { ...BASE, barcodes: Array.from({ length: 11 }, (_, i) => ({ code: `CODE${i}` })) },
    ]
    for (const payload of bad) {
      const res = await POST(postReq(payload))
      expect(res.status, JSON.stringify(payload)).toBe(400)
    }
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('validates the venue, supplier and category', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const noVenue = await POST(postReq({ ...BASE, venueId: 'v9' }))
    expect(noVenue.status).toBe(400)
    expect(await noVenue.json()).toEqual({ error: 'venueId is required' })

    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.supplier.findFirst.mockResolvedValueOnce(null)
    const badSupplier = await POST(postReq(BASE))
    expect(badSupplier.status).toBe(400)
    expect(await badSupplier.json()).toEqual({ error: 'Supplier not found for this venue' })

    prisma.inventoryCategory.findFirst.mockResolvedValueOnce(null)
    const badCategory = await POST(postReq(BASE))
    expect(badCategory.status).toBe(400)
    expect(await badCategory.json()).toEqual({
      error: 'CATEGORY MUST BE A LIVE CATEGORY IN THIS VENUE OR A BUILT-IN CATEGORY',
    })
    expect(prisma.inventoryCategory.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'c1',
        deletedAt: null,
        OR: [{ venueId: 'v1' }, { venueId: null, isBuiltIn: true }],
      },
      select: { id: true, name: true, tab: true },
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 BARCODE_IN_USE with conflicts before writing', async () => {
    prisma.inventoryItemBarcode.findMany.mockResolvedValueOnce([
      { code: '0036000291452', inventoryItemId: 'i9' },
    ])
    prisma.inventoryItem.findMany.mockResolvedValueOnce([{ id: 'i9', name: 'NUTELLA' }])

    const res = await POST(
      postReq({ ...BASE, barcodes: [{ code: '036000291452', label: null }] }),
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0036000291452', itemId: 'i9', itemName: 'NUTELLA' }],
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 and skips code/alias writes when a barcode is taken during the write', async () => {
    prisma.inventoryItemBarcode.findMany
      .mockResolvedValueOnce([]) // pre-check
      .mockResolvedValueOnce([{ code: '0036000291452', inventoryItemId: 'i9' }]) // inside tx
    prisma.inventoryItem.findMany.mockResolvedValueOnce([{ id: 'i9', name: 'NUTELLA' }])

    const res = await POST(
      postReq({ ...BASE, barcodes: [{ code: '036000291452', label: null }] }),
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0036000291452', itemId: 'i9', itemName: 'NUTELLA' }],
    })
    expect(prisma.supplierItemCode.upsert).not.toHaveBeenCalled()
    expect(prisma.supplierItemAlias.upsert).not.toHaveBeenCalled()
    expect(prisma.inventoryItemBarcode.create).not.toHaveBeenCalled()
  })
})
