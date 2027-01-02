import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  findBarcodeConflicts,
  syncItemBarcodes,
} = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
  findBarcodeConflicts: vi.fn(),
  syncItemBarcodes: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/inventory-usage.server', () => ({ findInventoryBlockers: vi.fn() }))
vi.mock('@/lib/inventory-barcodes.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/inventory-barcodes.server')>(
    '@/lib/inventory-barcodes.server',
  )
  return { ...actual, findBarcodeConflicts, syncItemBarcodes }
})

import { GET, PUT } from './route'
import { BarcodeConflictError } from '@/lib/inventory-barcodes.server'

const params = { params: { id: 'i1' } }

function putReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/inventory/i1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.inventoryItem.findFirst.mockResolvedValue({ id: 'i1', venueId: 'v1' })
  prisma.inventoryItem.update.mockResolvedValue({ id: 'i1' })
  findBarcodeConflicts.mockResolvedValue([])
  syncItemBarcodes.mockResolvedValue([])
})

describe('GET /api/admin/inventory/[id] — barcodes', () => {
  it('includes live barcodes ordered by createdAt', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'i1',
      venueId: 'v1',
      name: 'FLOUR',
      barcodes: [{ id: 'b1', code: '00123', label: 'CASE' }],
    })
    const res = await GET(new NextRequest('http://localhost/api/admin/inventory/i1'), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          barcodes: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { id: true, code: true, label: true },
          },
        }),
      }),
    )
    expect(body.barcodes).toEqual([{ id: 'b1', code: '00123', label: 'CASE' }])
  })
})

describe('PUT /api/admin/inventory/[id] — barcode replace-set', () => {
  it('syncs the replace-set and returns the saved barcodes', async () => {
    syncItemBarcodes.mockResolvedValue([{ id: 'b2', code: '00999', label: 'CASE' }])
    const res = await PUT(
      putReq({
        barcodes: [
          { code: '0123', label: 'each' },
          { code: '00999', label: 'case' },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i1' },
      data: expect.objectContaining({}),
      include: { category: true },
    })
    expect(prisma.inventoryItem.update.mock.calls[0][0].data).not.toHaveProperty('barcodes')
    expect(findBarcodeConflicts).toHaveBeenCalledWith('v1', ['0123', '00999'], 'i1')
    expect(syncItemBarcodes).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [
        { code: '0123', label: 'EACH' },
        { code: '00999', label: 'CASE' },
      ],
    })
    expect(await res.json()).toEqual({
      id: 'i1',
      barcodes: [{ id: 'b2', code: '00999', label: 'CASE' }],
    })
  })

  it('syncs an empty list so removed barcodes are soft-deleted', async () => {
    const res = await PUT(putReq({ barcodes: [] }), params)
    expect(res.status).toBe(200)
    expect(syncItemBarcodes).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i1',
      barcodes: [],
    })
    expect(findBarcodeConflicts).not.toHaveBeenCalled()
  })

  it('leaves barcodes untouched when the field is omitted', async () => {
    const res = await PUT(putReq({ name: 'FLOUR' }), params)
    expect(res.status).toBe(200)
    expect(findBarcodeConflicts).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({ id: 'i1' })
  })

  it('rejects invalid barcode payloads with 400 before updating the item', async () => {
    for (const barcodes of ['00123', [{ code: '' }], [{ code: 'ABC', label: 'x'.repeat(40) }]]) {
      const res = await PUT(putReq({ barcodes }), params)
      expect(res.status, JSON.stringify(barcodes)).toBe(400)
    }
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })

  it('returns 409 when a code is live on another item in the venue', async () => {
    findBarcodeConflicts.mockResolvedValue([{ code: '0123', itemId: 'i2' }])
    const res = await PUT(putReq({ name: 'FLOUR', barcodes: [{ code: '0123' }] }), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0123', itemId: 'i2' }],
    })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })

  it('returns 409 if the code is taken between check and sync', async () => {
    syncItemBarcodes.mockRejectedValue(
      new BarcodeConflictError({ code: '0123', itemId: 'i2' }),
    )
    const res = await PUT(putReq({ barcodes: [{ code: '0123' }] }), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '0123', itemId: 'i2' }],
    })
  })

  it('refuses a manager editing another venue’s item', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v2' } })
    const res = await PUT(putReq({ barcodes: [{ code: '0123' }] }), params)
    expect(res.status).toBe(403)
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })
})
