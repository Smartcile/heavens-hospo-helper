import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prismaRef, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prismaRef: { current: null as Record<string, unknown> | null },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: new Proxy(
    {},
    {
      get: (_target, prop) => (prismaRef.current as Record<PropertyKey, unknown> | null)?.[prop],
    },
  ),
}))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { POST } from './route'
import { createInventoryMergeMockPrisma, inventoryMergeItem } from '@/test-helpers/inventory-merge-prisma'

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
}

function request(body: unknown, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/inventory/merge/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function setMock(
  items: Record<string, unknown>[] = [inventoryMergeItem('m1', { totalQty: 2 }), inventoryMergeItem('d1', { totalQty: 3 })],
  references: Record<string, Record<string, unknown>[]> = {},
) {
  const mock = createInventoryMergeMockPrisma({ items, references })
  prismaRef.current = mock.prisma
  return mock
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  setMock()
})

describe('POST /api/admin/inventory/merge/preview', () => {
  it('401s without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'] }))).status).toBe(401)
  })

  it('403s without the edit grant or the delete grant', async () => {
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'] }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')

    guardAccess.mockImplementationOnce(async () => null)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'] }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.delete')

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValueOnce(true)
    staffHasPermission.mockResolvedValueOnce(false)
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))).status).toBe(403)
  })

  it('400s on bad input', async () => {
    for (const body of [
      {},
      { masterId: 'm1' },
      { masterId: 'm1', duplicateIds: [] },
      { masterId: 'm1', duplicateIds: [''] },
      { masterId: 'm1', duplicateIds: ['d1', 'd1'] },
      { masterId: 'm1', duplicateIds: ['m1'] },
      { masterId: 'm1', duplicateIds: [42] },
    ]) {
      const res = await POST(request(body))
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
  })

  it('400s VENUE_REQUIRED for a multi-venue ALL VENUES request', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'ADMIN ONE' },
    })
    const res = await POST(request({ masterId: 'm1', duplicateIds: ['d1'] }, 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'SELECT A VENUE IN THE LEFT PANEL', code: 'VENUE_REQUIRED' })
  })

  it('403s a manager naming another venue or items from different venues', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'M' },
    })
    const otherVenue = await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v2' }))
    expect(otherVenue.status).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    setMock([
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { venueId: 'v2', totalQty: 2 }),
    ])
    const crossVenue = await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))
    expect(crossVenue.status).toBe(403)
    expect(await crossVenue.json()).toEqual({ error: 'ITEMS ARE AT DIFFERENT VENUES' })
  })

  it('404s a missing item and 409s a hidden item', async () => {
    setMock([inventoryMergeItem('m1')])
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))).status).toBe(404)

    setMock([
      inventoryMergeItem('m1'),
      inventoryMergeItem('d1', { deletedAt: new Date('2027-01-02') }),
    ])
    const hidden = await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))
    expect(hidden.status).toBe(409)
    expect(await hidden.json()).toMatchObject({ error: 'ITEM IS HIDDEN', code: 'ITEM_HIDDEN' })
  })

  it('200s with the preview fields, reference counts, conflicts and fingerprint', async () => {
    setMock(
      [
        inventoryMergeItem('m1', { name: 'MASTER', totalQty: 2 }),
        inventoryMergeItem('d1', { name: 'DUP', totalQty: 3, storageNotes: 'TOP SHELF' }),
      ],
      {
        recipeLineItem: [{ id: 'rl1', recipeId: 'r1', inventoryItemId: 'd1' }],
        stocktakeLineItem: [
          { id: 'sk-m', recordId: 'rec1', itemId: 'm1', countedQuantity: 1, expectedQuantity: 1 },
          { id: 'sk-d', recordId: 'rec1', itemId: 'd1', countedQuantity: 2, expectedQuantity: 1 },
        ],
      },
    )
    const res = await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.master).toMatchObject({ id: 'm1', name: 'MASTER' })
    expect(body.duplicates).toHaveLength(1)
    expect(body.fields.find((field: { key: string }) => field.key === 'totalQty')).toMatchObject({
      sourceId: '__SUM__',
      value: 5,
      sumValue: 5,
    })
    expect(body.fields.find((field: { key: string }) => field.key === 'storageNotes')).toMatchObject({
      sourceId: 'd1',
      value: 'TOP SHELF',
      autoFilled: true,
    })
    expect(body.referenceCounts.byTable).toMatchObject({ recipeLineItem: 1, stocktakeLineItem: 1 })
    expect(body.conflicts.map((conflict: { code: string }) => conflict.code)).toContain('STOCKTAKE_LINE_SUMMED')
    expect(body.warnings).toEqual([])
    expect(body.hardBlocks).toEqual([])
    expect(typeof body.fingerprint).toBe('string')
    expect(body.fingerprint.length).toBeGreaterThan(0)
    expect(prismaRef.current?.$transaction).not.toHaveBeenCalled()
  })
})
