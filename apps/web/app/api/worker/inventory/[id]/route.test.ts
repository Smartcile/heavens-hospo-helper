import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerProfileAllows, getInventoryUsageDetail } = vi.hoisted(() => ({
  prisma: { inventoryItem: { findFirst: vi.fn() } },
  getWorkerSession: vi.fn(),
  workerProfileAllows: vi.fn(),
  getInventoryUsageDetail: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerProfileAllows }))
vi.mock('@/lib/inventory-usage.server', () => ({ getInventoryUsageDetail }))

import { GET } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const params = { params: { id: 'i1' } }
const request = new NextRequest('http://localhost/api/worker/inventory/i1')

const EMPTY_USAGE = {
  recipes: [],
  products: [],
  serves: [],
  menus: [],
  summary: { recipeCount: 0, productCount: 0, serveCount: 0, menuCount: 0 },
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  workerProfileAllows.mockResolvedValue(false)
  getInventoryUsageDetail.mockResolvedValue(EMPTY_USAGE)
  prisma.inventoryItem.findFirst.mockResolvedValue(null)
})

describe('GET /api/worker/inventory/[id] (#703)', () => {
  it('guards on worker.inventory.view', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET(request, params)).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await GET(request, params)).status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.view')
  })

  it('scopes the lookup to the session venue and live items (404 otherwise)', async () => {
    const res = await GET(request, params)
    expect(res.status).toBe(404)
    expect(prisma.inventoryItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'i1', venueId: 'v1', deletedAt: null },
        select: expect.objectContaining({
          totalQty: true,
          stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
          barcodes: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { id: true, code: true, label: true },
          },
          storageLocations: expect.objectContaining({
            where: { deletedAt: null },
          }),
        }),
      }),
    )
    expect(getInventoryUsageDetail).not.toHaveBeenCalled()
  })

  it('returns item detail, on-hand stock, live barcodes, where-used usage and canEdit', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'i1',
      name: 'FLOUR',
      unit: 'KG',
      storageType: 'AMBIENT',
      totalQty: 25,
      stockBalance: { qty: 7.5, unit: 'KG', deletedAt: null },
      category: { id: 'c1', name: 'FOOD' },
      storageLocations: [
        {
          id: 'loc1',
          qty: 10,
          notes: 'TOP SHELF',
          section: { id: 'sec1', name: 'DRY STORE', department: { name: 'KITCHEN' } },
        },
      ],
      barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
    })
    workerProfileAllows.mockResolvedValue(true)
    const usage = {
      recipes: [{ id: 'r1', name: 'BREAD' }],
      products: [{ id: 'm1', name: 'SOURDOUGH', howToServe: null }],
      serves: [],
      menus: [],
      summary: { recipeCount: 1, productCount: 1, serveCount: 0, menuCount: 0 },
    }
    getInventoryUsageDetail.mockResolvedValue(usage)

    const res = await GET(request, params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(getInventoryUsageDetail).toHaveBeenCalledWith('i1')
    expect(body).toEqual({
      item: {
        id: 'i1',
        name: 'FLOUR',
        unit: 'KG',
        storageType: 'AMBIENT',
        category: 'FOOD',
        categoryId: 'c1',
        onHand: { qty: 7.5, unit: 'KG' },
        storageLocations: [
          {
            id: 'loc1',
            sectionName: 'DRY STORE',
            departmentName: 'KITCHEN',
            qty: 10,
            notes: 'TOP SHELF',
          },
        ],
        barcodes: [{ id: 'b1', code: '00123', label: 'EACH' }],
      },
      usage,
      canEdit: true,
    })
  })

  it('falls back to totalQty when there is no live stock balance', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'i1',
      name: 'FLOUR',
      unit: 'KG',
      storageType: 'AMBIENT',
      totalQty: 12,
      stockBalance: { qty: 99, unit: 'KG', deletedAt: new Date() },
      category: { id: 'c1', name: 'FOOD' },
      storageLocations: [],
      barcodes: [],
    })

    const res = await GET(request, params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.item.onHand).toEqual({ qty: 12, unit: 'KG' })
  })
})
