import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
vi.mock('@/lib/inventory-barcodes.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inventory-barcodes.server')>()
  return {
    ...actual,
    findBarcodeConflicts: vi.fn(),
    syncItemBarcodes: vi.fn(),
  }
})

const { prisma, getWorkerSession, workerProfileAllows } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    inventoryCategory: { findFirst: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerProfileAllows: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerProfileAllows }))

import { GET, POST } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import {
  BarcodeConflictError,
  findBarcodeConflicts,
  syncItemBarcodes,
} from '@/lib/inventory-barcodes.server'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }

function postReq(body: unknown) {
  return new NextRequest('http://localhost/api/worker/inventory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  workerProfileAllows.mockResolvedValue(false)
  prisma.inventoryItem.findMany.mockResolvedValue([])
  prisma.inventoryItem.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'i-new',
      ...data,
    }),
  )
  prisma.inventoryItem.update.mockResolvedValue({})
  prisma.inventoryCategory.findFirst.mockResolvedValue({ id: 'c1' })
  vi.mocked(findBarcodeConflicts).mockResolvedValue([])
  vi.mocked(syncItemBarcodes).mockResolvedValue([
    { id: 'b1', code: '0036000291452', label: 'EACH' },
  ])
})

describe('GET /api/worker/inventory (#703)', () => {
  it('guards on worker.inventory.view and requires a session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    const unauth = await GET(new NextRequest('http://localhost/api/worker/inventory'))
    expect(unauth.status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    const denied = await GET(new NextRequest('http://localhost/api/worker/inventory'))
    expect(denied.status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.view')
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled()
  })

  it('lists live items for the session venue with live barcodes and on-hand stock', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i1',
        name: 'FLOUR',
        unit: 'KG',
        storageType: 'AMBIENT',
        totalQty: 25,
        stockBalance: { qty: 7.5, unit: 'KG', deletedAt: null },
        category: { id: 'c1', name: 'FOOD' },
        barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
      },
    ])
    const res = await GET(new NextRequest('http://localhost/api/worker/inventory'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      select: expect.objectContaining({
        id: true,
        name: true,
        unit: true,
        storageType: true,
        totalQty: true,
        stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
        category: { select: { id: true, name: true } },
        barcodes: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true, code: true, label: true },
        },
      }),
      orderBy: { name: 'asc' },
    })
    expect(body).toEqual({
      items: [
        {
          id: 'i1',
          name: 'FLOUR',
          unit: 'KG',
          storageType: 'AMBIENT',
          category: { id: 'c1', name: 'FOOD' },
          barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
          onHand: { qty: 7.5, unit: 'KG' },
        },
      ],
      canEdit: false,
    })
    expect(workerProfileAllows).toHaveBeenCalledWith(session, 'worker.inventory.edit')
  })

  it('falls back to totalQty when there is no live balance row', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i2',
        name: 'SUGAR',
        unit: 'KG',
        storageType: 'AMBIENT',
        totalQty: 8,
        stockBalance: null,
        category: { id: 'c1', name: 'FOOD' },
        barcodes: [],
      },
    ])
    const res = await GET(new NextRequest('http://localhost/api/worker/inventory'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.items[0].onHand).toEqual({ qty: 8, unit: 'KG' })
  })

  it('applies the optional q name filter and reports edit access', async () => {
    workerProfileAllows.mockResolvedValue(true)
    const res = await GET(
      new NextRequest('http://localhost/api/worker/inventory?q=sauce'),
    )
    const body = await res.json()

    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          name: { contains: 'sauce', mode: 'insensitive' },
        },
      }),
    )
    expect(body.canEdit).toBe(true)
  })
})

describe('POST /api/worker/inventory (#704)', () => {
  it('requires worker.inventory.edit and a session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq({ name: 'FLOUR', categoryId: 'c1' }))).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    const denied = await POST(postReq({ name: 'FLOUR', categoryId: 'c1' }))
    expect(denied.status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.edit')
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('rejects missing or malformed fields with 400 before touching the database', async () => {
    const invalidBodies: unknown[] = [
      {},
      { categoryId: 'c1' },
      { name: '   ', categoryId: 'c1' },
      { name: 42, categoryId: 'c1' },
      { name: 'X'.repeat(121), categoryId: 'c1' },
      { name: 'FLOUR' },
      { name: 'FLOUR', categoryId: '   ' },
      { name: 'FLOUR', categoryId: 'c1', unit: 42 },
      { name: 'FLOUR', categoryId: 'c1', unit: 'X'.repeat(21) },
      { name: 'FLOUR', categoryId: 'c1', storageType: 'WARM' },
      { name: 'FLOUR', categoryId: 'c1', storageType: 5 },
      { name: 'FLOUR', categoryId: 'c1', totalQty: -1 },
      { name: 'FLOUR', categoryId: 'c1', totalQty: 1.5 },
      { name: 'FLOUR', categoryId: 'c1', totalQty: 'abc' },
      { name: 'FLOUR', categoryId: 'c1', totalQty: 2_147_483_648 },
      { name: 'FLOUR', categoryId: 'c1', totalQty: '2147483648' },
      { name: 'FLOUR', categoryId: 'c1', defaultParLevel: -2 },
      { name: 'FLOUR', categoryId: 'c1', defaultParLevel: '1.2' },
      { name: 'FLOUR', categoryId: 'c1', defaultParLevel: 2_147_483_648 },
      { name: 'FLOUR', categoryId: 'c1', defaultParLevel: '2147483648' },
      { name: 'FLOUR', categoryId: 'c1', allergyInfo: 12 },
      { name: 'FLOUR', categoryId: 'c1', allergyInfo: 'X'.repeat(201) },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: 'https://example.com/a.jpg' },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: [42] },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: ['javascript:alert(1)'] },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: ['/uploads/a.jpg'] },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: [`https://example.com/${'a'.repeat(2050)}`] },
      { name: 'FLOUR', categoryId: 'c1', imageUrls: Array.from({ length: 11 }, (_, i) => `https://e.com/${i}.jpg`) },
      { name: 'FLOUR', categoryId: 'c1', barcodes: '00123' },
      { name: 'FLOUR', categoryId: 'c1', barcodes: [{ code: '' }] },
      { name: 'FLOUR', categoryId: 'c1', barcodes: Array.from({ length: 11 }, (_, i) => ({ code: `000000000000${i}` })) },
    ]
    for (const body of invalidBodies) {
      const res = await POST(postReq(body))
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(prisma.inventoryCategory.findFirst).not.toHaveBeenCalled()
  })

  it('accepts only a live venue category or a global built-in category', async () => {
    prisma.inventoryCategory.findFirst.mockResolvedValueOnce(null)
    const res = await POST(postReq({ name: 'FLOUR', categoryId: 'c-other' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'CATEGORY MUST BE A LIVE CATEGORY IN THIS VENUE OR A BUILT-IN CATEGORY',
    })
    expect(prisma.inventoryCategory.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'c-other',
        deletedAt: null,
        OR: [{ venueId: 'v1' }, { venueId: null, isBuiltIn: true }],
      },
      select: { id: true },
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('creates the item in the session venue with normalised fields and links the barcode', async () => {
    prisma.inventoryItem.create.mockImplementationOnce(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'i-new',
        ...data,
        unit: data.unit,
      }),
    )

    const res = await POST(
      postReq({
        name: '  nutella   spread ',
        categoryId: ' c1 ',
        unit: ' kg ',
        storageType: 'chilled',
        totalQty: '5',
        defaultParLevel: 2,
        allergyInfo: '  milk,   nuts ',
        imageUrls: ['https://images.openfoodfacts.org/front.jpg', 'https://images.openfoodfacts.org/front.jpg'],
        barcodes: [{ code: '036000291452', label: 'each' }],
        venueId: 'v-other',
        supplierId: 'sup-1',
        costPrice: 99,
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'NUTELLA SPREAD',
        categoryId: 'c1',
        unit: 'KG',
        storageType: 'CHILLED',
        totalQty: 5,
        defaultParLevel: 2,
        allergyInfo: 'milk, nuts',
        imageUrls: ['https://images.openfoodfacts.org/front.jpg'],
      },
    })
    expect(findBarcodeConflicts).toHaveBeenCalledWith('v1', ['0036000291452'])
    expect(syncItemBarcodes).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i-new',
      barcodes: [{ code: '0036000291452', label: 'EACH' }],
    })
    expect(body.item).toMatchObject({
      id: 'i-new',
      venueId: 'v1',
      name: 'NUTELLA SPREAD',
      unit: 'KG',
      totalQty: 5,
      barcodes: [{ id: 'b1', code: '0036000291452', label: 'EACH' }],
      onHand: { qty: 5, unit: 'KG' },
    })
  })

  it('defaults unit, storage type and quantities and creates without barcodes or images', async () => {
    const res = await POST(postReq({ name: 'flour', categoryId: 'c1' }))
    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        name: 'FLOUR',
        categoryId: 'c1',
        unit: 'EA',
        storageType: 'AMBIENT',
        totalQty: 0,
        defaultParLevel: 0,
        allergyInfo: null,
      },
    })
    expect(findBarcodeConflicts).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.item.barcodes).toEqual([])
  })

  it('accepts the signed 32-bit int maximum and rejects values that would overflow Prisma Int', async () => {
    const ok = await POST(
      postReq({
        name: 'flour',
        categoryId: 'c1',
        totalQty: 2_147_483_647,
        defaultParLevel: '2147483647',
      }),
    )
    expect(ok.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        totalQty: 2_147_483_647,
        defaultParLevel: 2_147_483_647,
      }),
    })
    prisma.inventoryItem.create.mockClear()

    for (const body of [
      { name: 'FLOUR', categoryId: 'c1', totalQty: 2_147_483_648 },
      { name: 'FLOUR', categoryId: 'c1', defaultParLevel: 2_147_483_648 },
    ]) {
      const bad = await POST(postReq(body))
      expect(bad.status).toBe(400)
      expect(await bad.json()).toEqual({
        error: expect.stringMatching(/MUST BE 2147483647 OR LESS/),
      })
    }
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 BARCODE_IN_USE with the conflicting item name before creating anything', async () => {
    vi.mocked(findBarcodeConflicts).mockResolvedValueOnce([
      { code: '0036000291452', itemId: 'i2' },
    ])
    prisma.inventoryItem.findMany.mockResolvedValueOnce([{ id: 'i2', name: 'COLA' }])

    const res = await POST(
      postReq({ name: 'COLA', categoryId: 'c1', barcodes: [{ code: '036000291452' }] }),
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0036000291452', itemId: 'i2', itemName: 'COLA' }],
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })

  it('soft-deletes the new item and returns 409 when a barcode conflict races the write', async () => {
    vi.mocked(syncItemBarcodes).mockRejectedValueOnce(
      new BarcodeConflictError({ code: '0036000291452', itemId: 'i3' }),
    )
    prisma.inventoryItem.findMany.mockResolvedValueOnce([{ id: 'i3', name: 'PEPSI' }])

    const res = await POST(
      postReq({ name: 'COLA', categoryId: 'c1', barcodes: [{ code: '036000291452' }] }),
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0036000291452', itemId: 'i3', itemName: 'PEPSI' }],
    })
    expect(prisma.inventoryItem.create).toHaveBeenCalled()
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i-new' },
      data: { deletedAt: expect.any(Date) },
    })
  })
})
