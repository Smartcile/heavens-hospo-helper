import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, addBarcodeToItem } = vi.hoisted(() => ({
  prisma: { inventoryItem: { findFirst: vi.fn() } },
  getWorkerSession: vi.fn(),
  addBarcodeToItem: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/inventory-barcodes.server', () => ({ addBarcodeToItem }))

import { POST } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const params = { params: { id: 'i1' } }
const post = (body: unknown) =>
  new NextRequest('http://localhost/api/worker/inventory/i1/barcodes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  prisma.inventoryItem.findFirst.mockResolvedValue({ id: 'i1' })
  addBarcodeToItem.mockResolvedValue({
    ok: true,
    created: true,
    barcode: { id: 'b1', code: '00123', label: 'EACH' },
  })
})

describe('POST /api/worker/inventory/[id]/barcodes (#703)', () => {
  it('requires worker.inventory.edit and a session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await POST(post({ code: '00123' }), params)).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    const denied = await POST(post({ code: '00123' }), params)
    expect(denied.status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.edit')
    expect(addBarcodeToItem).not.toHaveBeenCalled()
  })

  it('is venue-scoped and 404s a missing or foreign item', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue(null)
    const res = await POST(post({ code: '00123' }), params)
    expect(res.status).toBe(404)
    expect(prisma.inventoryItem.findFirst).toHaveBeenCalledWith({
      where: { id: 'i1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(addBarcodeToItem).not.toHaveBeenCalled()
  })

  it('validates and normalises the code and label before linking', async () => {
    for (const body of [{}, { code: '' }, { code: 123 }, { code: '123', label: 9 }, { code: '123', label: 'x'.repeat(40) }]) {
      const res = await POST(post(body), params)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(addBarcodeToItem).not.toHaveBeenCalled()
  })

  it('links a normalised code with its optional EACH / CASE label (201)', async () => {
    const res = await POST(
      post({ code: ' 036000291452 ', label: 'each' }),
      params,
    )
    expect(res.status).toBe(201)
    expect(addBarcodeToItem).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i1',
      code: '0036000291452',
      label: 'EACH',
    })
    expect(await res.json()).toEqual({
      barcode: { id: 'b1', code: '00123', label: 'EACH' },
    })
  })

  it('returns 200 when the code is already live on the same item (label update / no-op)', async () => {
    addBarcodeToItem.mockResolvedValue({
      ok: true,
      created: false,
      barcode: { id: 'b1', code: '00123', label: 'CASE' },
    })
    const res = await POST(post({ code: '00123', label: 'case' }), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      barcode: { id: 'b1', code: '00123', label: 'CASE' },
    })
  })

  it('returns 409 BARCODE_IN_USE when the code is live on another item', async () => {
    addBarcodeToItem.mockResolvedValue({
      ok: false,
      conflict: { code: '00123', itemId: 'i2' },
    })
    const res = await POST(post({ code: '00123' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'BARCODE IN USE',
      code: 'BARCODE_IN_USE',
    })
  })
})
