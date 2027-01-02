import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    inventoryItem: { findFirst: vi.fn(), update: vi.fn() },
    recordMergeEvent: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { POST } from './route'

const params = { params: { id: 'i1' } }

function req() {
  return new NextRequest('http://localhost/api/admin/inventory/i1/restore', { method: 'POST' })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.inventoryItem.findFirst.mockResolvedValue({
    id: 'i1',
    venueId: 'v1',
    deletedAt: new Date('2027-01-02'),
  })
  prisma.inventoryItem.update.mockResolvedValue({})
  prisma.recordMergeEvent.findFirst.mockResolvedValue(null)
})

describe('POST /api/admin/inventory/[id]/restore', () => {
  it('restores a normally deleted item', async () => {
    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(prisma.recordMergeEvent.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        entityType: 'INVENTORY_ITEM',
        duplicateIds: { has: 'i1' },
        deletedAt: null,
      },
      select: { id: true },
    })
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'i1' },
      data: { deletedAt: null },
    })
  })

  it('409s a merged-away duplicate — merge is not undoable', async () => {
    prisma.recordMergeEvent.findFirst.mockResolvedValue({ id: 'evt-1' })
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'THIS ITEM WAS MERGED INTO ANOTHER ITEM',
      code: 'ITEM_MERGED',
    })
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled()
  })

  it('401s without a session, 403s without restore permission and 404s a live/missing item', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(req(), params)).status).toBe(401)

    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(req(), params)).status).toBe(403)

    staffHasPermission.mockResolvedValueOnce(false)
    expect((await POST(req(), params)).status).toBe(403)

    prisma.inventoryItem.findFirst.mockResolvedValueOnce(null)
    expect((await POST(req(), params)).status).toBe(404)
  })
})
