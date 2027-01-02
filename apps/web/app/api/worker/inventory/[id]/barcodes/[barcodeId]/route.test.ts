import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, removeItemBarcode } = vi.hoisted(() => ({
  prisma: { inventoryItem: { findFirst: vi.fn() } },
  getWorkerSession: vi.fn(),
  removeItemBarcode: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/inventory-barcodes.server', () => ({ removeItemBarcode }))

import { DELETE } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const params = { params: { id: 'i1', barcodeId: 'b1' } }
const request = new NextRequest('http://localhost/api/worker/inventory/i1/barcodes/b1', {
  method: 'DELETE',
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  prisma.inventoryItem.findFirst.mockResolvedValue({ id: 'i1' })
  removeItemBarcode.mockResolvedValue(true)
})

describe('DELETE /api/worker/inventory/[id]/barcodes/[barcodeId] (#703)', () => {
  it('requires worker.inventory.edit', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await DELETE(request, params)).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await DELETE(request, params)).status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.edit')
    expect(removeItemBarcode).not.toHaveBeenCalled()
  })

  it('is venue-scoped and 404s a missing or foreign item', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue(null)
    const res = await DELETE(request, params)
    expect(res.status).toBe(404)
    expect(removeItemBarcode).not.toHaveBeenCalled()
    expect(prisma.inventoryItem.findFirst).toHaveBeenCalledWith({
      where: { id: 'i1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
  })

  it('404s when the barcode does not belong to the item / venue / is already deleted', async () => {
    removeItemBarcode.mockResolvedValue(false)
    const res = await DELETE(request, params)
    expect(res.status).toBe(404)
    expect(removeItemBarcode).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i1',
      barcodeId: 'b1',
    })
  })

  it('soft-deletes the barcode', async () => {
    const res = await DELETE(request, params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(removeItemBarcode).toHaveBeenCalledWith({
      venueId: 'v1',
      itemId: 'i1',
      barcodeId: 'b1',
    })
  })
})
