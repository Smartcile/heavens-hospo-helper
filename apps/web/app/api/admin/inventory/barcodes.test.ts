import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  staffHasPermission,
  findBarcodeConflicts,
  syncItemBarcodes,
} = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    collectionPartner: { findFirst: vi.fn() },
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
vi.mock('@/lib/inventory-barcodes.server', async () => {
  const actual = await vi.importActual<typeof import('@/lib/inventory-barcodes.server')>(
    '@/lib/inventory-barcodes.server',
  )
  return { ...actual, findBarcodeConflicts, syncItemBarcodes }
})

import { GET, POST } from './route'
import { BarcodeConflictError } from '@/lib/inventory-barcodes.server'

function postReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/inventory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.collectionPartner.findFirst.mockResolvedValue(null)
  prisma.inventoryItem.findMany.mockResolvedValue([])
  prisma.inventoryItem.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'i-new',
    ...data,
  }))
  prisma.inventoryItem.delete.mockResolvedValue({ id: 'i-new' })
  findBarcodeConflicts.mockResolvedValue([])
  syncItemBarcodes.mockResolvedValue([])
})

describe('GET /api/admin/inventory — live barcodes', () => {
  it('includes live barcodes ordered by createdAt', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'i1',
        name: 'FLOUR',
        barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
        _count: { elements: 0 },
      },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/inventory'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { in: ['v1'] }, deletedAt: null }),
        include: expect.objectContaining({
          barcodes: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { id: true, code: true, label: true },
          },
        }),
      }),
    )
    expect(body[0].barcodes).toEqual([{ id: 'b1', code: '00123', label: 'EACH' }])
  })

  it('requires a session and view access', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(new NextRequest('http://localhost/api/admin/inventory'))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(new NextRequest('http://localhost/api/admin/inventory'))).status).toBe(403)
  })
})

describe('POST /api/admin/inventory — barcodes', () => {
  const base = { name: 'flour', categoryId: 'c1' }

  it('normalises and stores barcodes on create (UPC-A zero-pad + uppercase label)', async () => {
    syncItemBarcodes.mockResolvedValue([
      { id: 'b1', code: '0036000291452', label: 'EACH' },
    ])
    const res = await POST(
      postReq({ ...base, barcodes: [{ code: '036000291452', label: 'each' }] }),
    )

    expect(res.status).toBe(201)
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'FLOUR', venueId: 'v1' }),
    })
    expect(syncItemBarcodes).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i-new',
      barcodes: [{ code: '0036000291452', label: 'EACH' }],
    })
    expect(await res.json()).toEqual(
      expect.objectContaining({
        id: 'i-new',
        barcodes: [{ id: 'b1', code: '0036000291452', label: 'EACH' }],
      }),
    )
  })

  it('leaves barcodes untouched when none are sent', async () => {
    const res = await POST(postReq(base))
    expect(res.status).toBe(201)
    expect(findBarcodeConflicts).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })

  it('rejects invalid barcode payloads with 400 before creating the item', async () => {
    for (const barcodes of ['00123', [{ code: '' }], [{ code: '111', label: 7 }], [null]]) {
      const res = await POST(postReq({ ...base, barcodes }))
      expect(res.status, JSON.stringify(barcodes)).toBe(400)
    }
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
  })

  it('returns 409 when a code is already live on another item in the venue', async () => {
    findBarcodeConflicts.mockResolvedValue([{ code: '00123', itemId: 'i2' }])
    const res = await POST(postReq({ ...base, barcodes: [{ code: '00123' }] }))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '00123', itemId: 'i2' }],
    })
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled()
    expect(syncItemBarcodes).not.toHaveBeenCalled()
  })

  it('scopes the conflict check to the target venue', async () => {
    await POST(postReq({ ...base, barcodes: [{ code: '00123' }] }))
    expect(findBarcodeConflicts).toHaveBeenCalledWith('v1', ['00123'])
  })

  it('rolls the new item back when the code is taken between check and write', async () => {
    syncItemBarcodes.mockRejectedValue(
      new BarcodeConflictError({ code: '00123', itemId: 'i2' }),
    )
    const res = await POST(postReq({ ...base, barcodes: [{ code: '00123' }] }))

    expect(res.status).toBe(409)
    expect(prisma.inventoryItem.delete).toHaveBeenCalledWith({ where: { id: 'i-new' } })
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
      conflicts: [{ code: '00123', itemId: 'i2' }],
    })
  })
})
