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
import { inventoryMergeFingerprint } from '@/lib/inventory-merge'
import { createInventoryMergeMockPrisma, inventoryMergeItem } from '@/test-helpers/inventory-merge-prisma'

const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
}

function request(body: unknown, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/inventory/merge/apply', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function setMock(
  items: Record<string, unknown>[] = [inventoryMergeItem('m1', { totalQty: 2 }), inventoryMergeItem('d1', { totalQty: 3 })],
  references: Record<string, Record<string, unknown>[]> = {},
) {
  const mock = createInventoryMergeMockPrisma({ items, references, eventId: 'evt-route-1' })
  prismaRef.current = mock.prisma
  return mock
}

function fingerprintOf(items: Record<string, unknown>[]) {
  return inventoryMergeFingerprint(items as unknown as { id: string; updatedAt: Date }[])
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  setMock()
})

describe('POST /api/admin/inventory/merge/apply', () => {
  it('401s without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    const res = await POST(
      request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp', venueId: 'v1' }),
    )
    expect(res.status).toBe(401)
  })

  it('403s without edit/delete grants or delete permission at the venue', async () => {
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp', venueId: 'v1' }))).status,
    ).toBe(403)

    guardAccess.mockImplementationOnce(async () => null)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp', venueId: 'v1' }))).status,
    ).toBe(403)

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValueOnce(true)
    staffHasPermission.mockResolvedValueOnce(false)
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp', venueId: 'v1' }))).status,
    ).toBe(403)
  })

  it('400s on bad input, malformed choices and a missing fingerprint', async () => {
    const fp = fingerprintOf([
      inventoryMergeItem('m1', { totalQty: 2 }),
      inventoryMergeItem('d1', { totalQty: 3 }),
    ])
    expect((await POST(request({ masterId: 'm1', duplicateIds: ['d1'], venueId: 'v1' }))).status).toBe(400)
    expect(
      (
        await POST(
          request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: fp, choices: [], venueId: 'v1' }),
        )
      ).status,
    ).toBe(400)
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: [], fingerprint: fp, venueId: 'v1' }))).status,
    ).toBe(400)
    expect(
      (
        await POST(
          request({ masterId: 'm1', duplicateIds: ['m1'], fingerprint: fp, venueId: 'v1' }),
        )
      ).status,
    ).toBe(400)
  })

  it('400s VENUE_REQUIRED for a multi-venue ALL VENUES request', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], name: 'ADMIN ONE' },
    })
    const res = await POST(
      request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp' }, 'admin-active-venue=all'),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'SELECT A VENUE IN THE LEFT PANEL', code: 'VENUE_REQUIRED' })
  })

  it('403s a manager naming another venue and rejects mixed-venue items', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'], name: 'M' },
    })
    expect(
      (
        await POST(
          request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'fp', venueId: 'v2' }),
        )
      ).status,
    ).toBe(403)

    getServerSession.mockResolvedValue(ADMIN)
    const items = [
      inventoryMergeItem('m1', { totalQty: 1 }),
      inventoryMergeItem('d1', { totalQty: 2, venueId: 'v2' }),
    ]
    setMock(items)
    const res = await POST(
      request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: fingerprintOf(items), venueId: 'v1' }),
    )
    expect(res.status).toBe(403)
  })

  it('404s a missing item, 409s a hidden item, stale preview and merge blocks', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 2 }),
      inventoryMergeItem('d1', { totalQty: 3 }),
    ]
    const fp = fingerprintOf(items)

    const missing = setMock([inventoryMergeItem('m1')])
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: fp, venueId: 'v1' }))).status,
    ).toBe(404)
    expect(missing.recordMergeEvent.create).not.toHaveBeenCalled()

    setMock([inventoryMergeItem('m1'), inventoryMergeItem('d1', { deletedAt: new Date('2027-01-02') })])
    expect(
      (await POST(request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: fp, venueId: 'v1' }))).status,
    ).toBe(409)

    setMock(items)
    const stale = await POST(
      request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: 'stale', venueId: 'v1' }),
    )
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ code: 'STALE_PREVIEW' })

    const blockedMock = setMock(items, {
      stockMovement: [{ id: 'sm1', inventoryItemId: 'd1' }],
    })
    const blocked = await POST(
      request({ masterId: 'm1', duplicateIds: ['d1'], fingerprint: fp, venueId: 'v1' }),
    )
    expect(blocked.status).toBe(409)
    const blockedBody = await blocked.json()
    expect(blockedBody).toMatchObject({ code: 'MERGE_BLOCKED', error: 'MERGE BLOCKED' })
    expect(blockedBody.hardBlocks.map((block: { code: string }) => block.code)).toContain('STOCK_LEDGER')
    expect(blockedMock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('409s STALE_PREVIEW when the duplicate soft-delete count is short', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 2 }),
      inventoryMergeItem('d1', { totalQty: 3 }),
      inventoryMergeItem('d2', { totalQty: 1 }),
    ]
    const mock = setMock(items)
    mock.inventoryItem.updateMany.mockResolvedValueOnce({ count: 1 })
    const res = await POST(
      request({
        masterId: 'm1',
        duplicateIds: ['d1', 'd2'],
        fingerprint: fingerprintOf(items),
        venueId: 'v1',
      }),
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'STALE_PREVIEW' })
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('422s invalid choices', async () => {
    const items = [
      inventoryMergeItem('m1', { totalQty: 2 }),
      inventoryMergeItem('d1', { totalQty: 3 }),
    ]
    const mock = setMock(items)
    const res = await POST(
      request({
        masterId: 'm1',
        duplicateIds: ['d1'],
        choices: { name: { sourceId: 'outside' } },
        fingerprint: fingerprintOf(items),
        venueId: 'v1',
      }),
    )
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ errors: expect.any(Array) })
    expect(mock.recordMergeEvent.create).not.toHaveBeenCalled()
  })

  it('200s and applies the merge transaction with audit row and soft-deleted duplicates', async () => {
    const items = [
      inventoryMergeItem('m1', { name: 'MASTER', totalQty: 2 }),
      inventoryMergeItem('d1', { name: 'DUP', totalQty: 3 }),
    ]
    const mock = setMock(items, {
      inventoryItemBarcode: [{ id: 'bc1', inventoryItemId: 'd1', code: '123', deletedAt: null }],
      recipeLineItem: [{ id: 'rl1', recipeId: 'r1', inventoryItemId: 'd1' }],
    })
    const res = await POST(
      request({
        masterId: 'm1',
        duplicateIds: ['d1'],
        choices: { name: { sourceId: 'd1' } },
        fingerprint: fingerprintOf(items),
        venueId: 'v1',
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      ok: true,
      masterId: 'm1',
      duplicateIds: ['d1'],
      eventId: 'evt-route-1',
    })
    expect(body.moved).toMatchObject({ inventoryItemBarcode: 1, recipeLineItem: 1 })
    expect(mock.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 15000 })
    expect(mock.delegates.inventoryItemBarcode.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['bc1'] } },
      data: { inventoryItemId: 'm1' },
    })
    expect(mock.delegates.recipeLineItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['rl1'] } },
      data: { inventoryItemId: 'm1' },
    })
    expect(mock.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { name: 'DUP', totalQty: 5 },
    })
    expect(mock.inventoryItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(mock.inventoryItem.delete).not.toHaveBeenCalled()
    expect(mock.recordMergeEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        entityType: 'INVENTORY_ITEM',
        masterId: 'm1',
        masterLabel: 'DUP',
        duplicateIds: ['d1'],
        actorId: 'a1',
        actorName: 'ADMIN ONE',
        moved: expect.objectContaining({ inventoryItemBarcode: 1, recipeLineItem: 1 }),
      }),
      select: { id: true },
    })
  })
})
