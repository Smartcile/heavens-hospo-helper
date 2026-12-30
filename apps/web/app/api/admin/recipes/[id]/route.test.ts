import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, tx, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => {
  const tx = {
    recipe: { update: vi.fn(), findUnique: vi.fn() },
    recipeLineItem: { deleteMany: vi.fn(), create: vi.fn() },
  }
  return {
    prisma: {
      recipe: { findFirst: vi.fn(), update: vi.fn() },
      unitOfMeasure: { findUnique: vi.fn() },
      $transaction: vi.fn(),
    },
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    staffHasPermission: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/recipe-line-kinds.server', () => ({ checkRecipeLineUnits: vi.fn() }))

import { DELETE, PUT } from './route'

const params = { params: { id: 'r1' } }

function deleteReq() {
  return new NextRequest('http://localhost/api/admin/recipes/r1', { method: 'DELETE' })
}

function putReq(body: unknown) {
  return new NextRequest('http://localhost/api/admin/recipes/r1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.recipe.findFirst.mockResolvedValue({
    id: 'r1',
    venueId: 'v1',
    yieldUnitId: 'u-each',
    stockItemId: null,
  })
  prisma.recipe.update.mockResolvedValue({ id: 'r1' })
  prisma.unitOfMeasure.findUnique.mockResolvedValue({ kind: 'COUNT' })
  prisma.$transaction.mockImplementation(async (cb: (client: typeof tx) => unknown) => cb(tx))
  tx.recipe.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'r1',
    ...data,
  }))
  tx.recipe.findUnique.mockResolvedValue({
    id: 'r1',
    yieldUnit: { id: 'u-each', name: 'EACH', kind: 'COUNT' },
    lineItems: [],
    menuItems: [],
    stockItem: null,
  })
})

describe('DELETE /api/admin/recipes/[id]', () => {
  it('soft-deletes an unstocked recipe', async () => {
    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(200)
    expect(prisma.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('blocks deleting a stocked recipe (unstock first)', async () => {
    prisma.recipe.findFirst.mockResolvedValue({ id: 'r1', venueId: 'v1', stockItemId: 'i-live' })

    const res = await DELETE(deleteReq(), params)

    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('THIS RECIPE IS STOCKED — UNSTOCK IT BEFORE DELETING')
    expect(prisma.recipe.update).not.toHaveBeenCalled()
  })

  it('404s a missing or soft-deleted recipe', async () => {
    prisma.recipe.findFirst.mockResolvedValue(null)
    expect((await DELETE(deleteReq(), params)).status).toBe(404)
  })
})

describe('PUT /api/admin/recipes/[id] — stocked yield-unit guard (#666 Phase 2a)', () => {
  it('rejects changing a stocked recipe to a non-COUNT yield unit with 400', async () => {
    prisma.recipe.findFirst.mockResolvedValue({
      id: 'r1',
      venueId: 'v1',
      yieldUnitId: 'u-each',
      stockItemId: 'i-made',
    })
    prisma.unitOfMeasure.findUnique.mockResolvedValue({ kind: 'MASS' })

    const res = await PUT(putReq({ yieldUnitId: 'u-kg' }), params)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1')
    expect(prisma.unitOfMeasure.findUnique).toHaveBeenCalledWith({
      where: { id: 'u-kg' },
      select: { kind: true },
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a VOLUME yield unit on a stocked recipe too', async () => {
    prisma.recipe.findFirst.mockResolvedValue({
      id: 'r1',
      venueId: 'v1',
      yieldUnitId: 'u-each',
      stockItemId: 'i-made',
    })
    prisma.unitOfMeasure.findUnique.mockResolvedValue({ kind: 'VOLUME' })

    const res = await PUT(putReq({ yieldUnitId: 'u-litre' }), params)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('allows a count→count yield unit change while stocked', async () => {
    prisma.recipe.findFirst.mockResolvedValue({
      id: 'r1',
      venueId: 'v1',
      yieldUnitId: 'u-each',
      stockItemId: 'i-made',
    })
    prisma.unitOfMeasure.findUnique.mockResolvedValue({ kind: 'COUNT' })

    const res = await PUT(putReq({ yieldUnitId: 'u-case' }), params)

    expect(res.status).toBe(200)
    expect(tx.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({ yieldUnitId: 'u-case' }),
    })
  })

  it('allows keeping the same yield unit while stocked without a lookup', async () => {
    prisma.recipe.findFirst.mockResolvedValue({
      id: 'r1',
      venueId: 'v1',
      yieldUnitId: 'u-each',
      stockItemId: 'i-made',
    })

    const res = await PUT(putReq({ yieldUnitId: 'u-each' }), params)

    expect(res.status).toBe(200)
    expect(prisma.unitOfMeasure.findUnique).not.toHaveBeenCalled()
    expect(tx.recipe.update).toHaveBeenCalled()
  })

  it('leaves an unstocked recipe free to use any yield unit', async () => {
    const res = await PUT(putReq({ yieldUnitId: 'u-kg' }), params)

    expect(res.status).toBe(200)
    expect(prisma.unitOfMeasure.findUnique).not.toHaveBeenCalled()
    expect(tx.recipe.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({ yieldUnitId: 'u-kg' }),
    })
  })
})
