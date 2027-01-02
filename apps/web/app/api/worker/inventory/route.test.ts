import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, workerProfileAllows } = vi.hoisted(() => ({
  prisma: { inventoryItem: { findMany: vi.fn() } },
  getWorkerSession: vi.fn(),
  workerProfileAllows: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerProfileAllows }))

import { GET } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  workerProfileAllows.mockResolvedValue(false)
  prisma.inventoryItem.findMany.mockResolvedValue([])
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
