import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession, ensureBuiltInInventoryCategories } = vi.hoisted(() => ({
  prisma: { inventoryCategory: { findMany: vi.fn() } },
  getWorkerSession: vi.fn(),
  ensureBuiltInInventoryCategories: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/inventory-category-defaults.server', () => ({ ensureBuiltInInventoryCategories }))

import { GET } from './route'
import { requireWorkerKey } from '@/lib/worker-route-guard'

const session = { staffId: 's1', venueId: 'v1', firstName: 'ALEX', role: 'STAFF' }
const request = new NextRequest('http://localhost/api/worker/inventory/categories')

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireWorkerKey).mockResolvedValue(null)
  getWorkerSession.mockResolvedValue(session)
  ensureBuiltInInventoryCategories.mockResolvedValue(undefined)
  prisma.inventoryCategory.findMany.mockResolvedValue([
    { id: 'c1', name: 'DRY GOODS', tab: 'FOOD', isBuiltIn: true },
    { id: 'c2', name: 'VENUE SPECIALS', tab: null, isBuiltIn: false },
  ])
})

describe('GET /api/worker/inventory/categories (#704)', () => {
  it('requires worker.inventory.edit and a session', async () => {
    getWorkerSession.mockResolvedValueOnce(null)
    expect((await GET(request)).status).toBe(401)

    vi.mocked(requireWorkerKey).mockResolvedValueOnce(
      NextResponse.json({ error: 'ACCESS DENIED' }, { status: 403 }),
    )
    expect((await GET(request)).status).toBe(403)
    expect(requireWorkerKey).toHaveBeenCalledWith(expect.anything(), 'worker.inventory.edit')
    expect(ensureBuiltInInventoryCategories).not.toHaveBeenCalled()
    expect(prisma.inventoryCategory.findMany).not.toHaveBeenCalled()
  })

  it('lazy-seeds built-ins and lists live built-in + session-venue categories', async () => {
    const res = await GET(request)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(ensureBuiltInInventoryCategories).toHaveBeenCalledWith(prisma)
    expect(prisma.inventoryCategory.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        OR: [{ venueId: null, isBuiltIn: true }, { venueId: 'v1' }],
      },
      orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, tab: true, isBuiltIn: true },
    })
    expect(body).toEqual({
      categories: [
        { id: 'c1', name: 'DRY GOODS', tab: 'FOOD', isBuiltIn: true },
        { id: 'c2', name: 'VENUE SPECIALS', tab: null, isBuiltIn: false },
      ],
    })
  })
})
