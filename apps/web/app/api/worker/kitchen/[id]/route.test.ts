import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { getWorkerSession, prisma } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  prisma: {
    wooOrderItem: { findUnique: vi.fn(), update: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { PATCH } from './route'

function patch(body: unknown) {
  return new NextRequest('http://localhost/api/worker/kitchen/l1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1',
    kitchenStatus: 'PENDING',
    kitchenStatusAt: null,
    kitchenStatusById: null,
    order: { venueId: 'v1', status: 'PENDING', deletedAt: null },
    ...overrides,
  }
}

const params = { params: { id: 'l1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  prisma.wooOrderItem.findUnique.mockResolvedValue(line())
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', firstName: 'JANE', lastName: 'DOE' }])
  prisma.wooOrderItem.update.mockResolvedValue({
    id: 'l1',
    kitchenStatus: 'COOKING',
    kitchenStatusAt: new Date('2026-11-30T05:00:00.000Z'),
  })
})

describe('PATCH /api/worker/kitchen/[id]', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    const res = await PATCH(patch({ status: 'COOKING' }), params)
    expect(res.status).toBe(401)
    expect(prisma.wooOrderItem.findUnique).not.toHaveBeenCalled()
  })

  it('rejects an unknown status before touching the database', async () => {
    const res = await PATCH(patch({ status: 'BURNT' }), params)
    expect(res.status).toBe(400)
    expect(prisma.wooOrderItem.findUnique).not.toHaveBeenCalled()
  })

  it('404s an unknown line', async () => {
    prisma.wooOrderItem.findUnique.mockResolvedValue(null)
    const res = await PATCH(patch({ status: 'COOKING' }), params)
    expect(res.status).toBe(404)
  })

  it('404s a line on another venue order', async () => {
    prisma.wooOrderItem.findUnique.mockResolvedValue(
      line({ order: { venueId: 'v2', status: 'PENDING', deletedAt: null } }),
    )
    const res = await PATCH(patch({ status: 'COOKING' }), params)
    expect(res.status).toBe(404)
    expect(prisma.wooOrderItem.update).not.toHaveBeenCalled()
  })

  it('409s a cancelled order', async () => {
    prisma.wooOrderItem.findUnique.mockResolvedValue(
      line({ order: { venueId: 'v1', status: 'CANCELLED', deletedAt: null } }),
    )
    const res = await PATCH(patch({ status: 'READY' }), params)
    expect(res.status).toBe(409)
    expect(prisma.wooOrderItem.update).not.toHaveBeenCalled()
  })

  it('is a no-op when the status is unchanged and never resets the waiting clock', async () => {
    const at = new Date('2026-11-30T04:50:00.000Z')
    prisma.wooOrderItem.findUnique.mockResolvedValue(
      line({ kitchenStatus: 'COOKING', kitchenStatusAt: at, kitchenStatusById: 's1' }),
    )

    const res = await PATCH(patch({ status: 'COOKING' }), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.wooOrderItem.update).not.toHaveBeenCalled()
    expect(body).toEqual({
      id: 'l1',
      kitchenStatus: 'COOKING',
      kitchenStatusAt: at.toISOString(),
      byName: 'JANE DOE',
    })
  })

  it('writes the status, the stamp and who set it', async () => {
    const res = await PATCH(patch({ status: 'COOKING' }), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.wooOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: {
        kitchenStatus: 'COOKING',
        kitchenStatusAt: expect.any(Date),
        kitchenStatusById: 's1',
      },
      select: { id: true, kitchenStatus: true, kitchenStatusAt: true },
    })
    expect(body).toEqual({
      id: 'l1',
      kitchenStatus: 'COOKING',
      kitchenStatusAt: '2026-11-30T05:00:00.000Z',
      byName: 'JANE DOE',
    })
  })
})
