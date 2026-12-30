import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    recipe: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))
vi.mock('@/lib/recipe-line-kinds.server', () => ({ checkRecipeLineUnits: vi.fn() }))

import { DELETE } from './route'

const params = { params: { id: 'r1' } }

function deleteReq() {
  return new NextRequest('http://localhost/api/admin/recipes/r1', { method: 'DELETE' })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'st1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.recipe.findFirst.mockResolvedValue({ id: 'r1', venueId: 'v1', stockItemId: null })
  prisma.recipe.update.mockResolvedValue({ id: 'r1' })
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
