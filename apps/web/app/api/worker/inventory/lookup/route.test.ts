import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: { inventoryItemBarcode: { findFirst: vi.fn() } },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))

import { GET } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const lookup = (code: string) =>
  new NextRequest(`http://localhost/api/worker/inventory/lookup?code=${encodeURIComponent(code)}`)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  prisma.inventoryItemBarcode.findFirst.mockResolvedValue(null)
})

describe('GET /api/worker/inventory/lookup (#703)', () => {
  it('guards on worker.inventory.view', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET(lookup('00123'))).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await GET(lookup('00123'))).status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.view')
    expect(prisma.inventoryItemBarcode.findFirst).not.toHaveBeenCalled()
  })

  it('rejects an empty or invalid code with 400', async () => {
    expect((await GET(new NextRequest('http://localhost/api/worker/inventory/lookup'))).status).toBe(400)
    expect((await GET(lookup('   '))).status).toBe(400)
    expect((await GET(lookup('ABC\u00E9'))).status).toBe(400)
    expect(prisma.inventoryItemBarcode.findFirst).not.toHaveBeenCalled()
  })

  it('resolves a known code in the session venue, normalising UPC-A to GTIN-13', async () => {
    prisma.inventoryItemBarcode.findFirst.mockResolvedValue({
      id: 'b1',
      code: '0036000291452',
      label: 'EACH',
      inventoryItem: {
        id: 'i1',
        name: 'COLA',
        unit: 'EA',
        storageType: 'CHILLED',
        category: { id: 'c1', name: 'BEVERAGE' },
      },
    })

    const res = await GET(lookup('036000291452'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.inventoryItemBarcode.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        code: '0036000291452',
        deletedAt: null,
        inventoryItem: { deletedAt: null },
      },
      select: expect.objectContaining({
        id: true,
        code: true,
        label: true,
        inventoryItem: expect.objectContaining({
          select: expect.objectContaining({ id: true, name: true, unit: true, storageType: true }),
        }),
      }),
    })
    expect(body).toEqual({
      code: '0036000291452',
      barcode: { id: 'b1', code: '0036000291452', label: 'EACH' },
      item: {
        id: 'i1',
        name: 'COLA',
        unit: 'EA',
        storageType: 'CHILLED',
        category: 'BEVERAGE',
        categoryId: 'c1',
      },
    })
  })

  it('returns 404 NOT FOUND and echoes the normalised code for an unknown barcode', async () => {
    const res = await GET(lookup('036000291452'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'NOT FOUND', code: '0036000291452' })

    const trimmed = await GET(lookup(' 00123 \n'))
    expect(await trimmed.json()).toEqual({ error: 'NOT FOUND', code: '00123' })
  })

  it('never resolves a soft-deleted barcode or a soft-deleted item (filters + venue)', async () => {
    // The query itself excludes deleted rows; when the DB returns nothing the
    // route returns the not-found state.
    prisma.inventoryItemBarcode.findFirst.mockResolvedValue(null)
    const res = await GET(lookup('00123'))
    expect(res.status).toBe(404)
    const where = prisma.inventoryItemBarcode.findFirst.mock.calls[0][0].where
    expect(where).toEqual({
      venueId: 'v1',
      code: '00123',
      deletedAt: null,
      inventoryItem: { deletedAt: null },
    })
  })
})
