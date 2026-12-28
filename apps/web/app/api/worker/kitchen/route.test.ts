import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { getWorkerSession, prisma, getTodayDate } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    wooOrder: { findMany: vi.fn() },
    floorPlanSetup: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  getTodayDate: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/utils', () => ({ getTodayDate }))

import { GET } from './route'

const TODAY = new Date('2026-11-30T00:00:00.000Z')
const TOMORROW = new Date('2026-12-01T00:00:00.000Z')

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    wooOrderId: 'W-100',
    orderNumber: null,
    calendarEventId: null,
    booking: null,
    items: [
      {
        id: 'l1',
        qty: 2,
        kitchenStatus: 'COOKING',
        kitchenStatusAt: new Date('2026-11-30T04:50:00.000Z'),
        kitchenStatusById: 's1',
        menuItem: { id: 'm1', name: 'FISH & CHIPS', dietaryInfo: 'GLUTEN' },
      },
      {
        id: 'l2',
        qty: 1,
        kitchenStatus: 'READY',
        kitchenStatusAt: null,
        kitchenStatusById: null,
        menuItem: { id: 'm2', name: 'STEAK', dietaryInfo: null },
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF' })
  getTodayDate.mockReturnValue(TODAY)
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.wooOrder.findMany.mockResolvedValue([order()])
  prisma.floorPlanSetup.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', firstName: 'JANE', lastName: 'DOE' }])
})

describe('GET /api/worker/kitchen', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(401)
    expect(prisma.wooOrder.findMany).not.toHaveBeenCalled()
  })

  it('scopes the day by the venue-local serviceDate with the legacy fulfillmentDate fallback', async () => {
    await GET()

    expect(getTodayDate).toHaveBeenCalledWith('Pacific/Auckland')
    expect(prisma.wooOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: 'v1',
          deletedAt: null,
          status: { not: 'CANCELLED' },
          OR: [
            { serviceDate: TODAY },
            { serviceDate: null, fulfillmentDate: { gte: TODAY, lt: TOMORROW } },
          ],
        },
      }),
    )
  })

  it('returns line ids, attribution and root counts', async () => {
    const res = await GET()
    const body = await res.json()

    expect(body.kitchenStatuses).toEqual(['PENDING', 'COOKING', 'READY', 'SERVED'])
    expect(body.counts).toEqual({ pending: 0, cooking: 2, ready: 1, served: 0, outstanding: 2 })
    expect(body.unassigned).toHaveLength(2)
    expect(body.unassigned[0]).toEqual({
      id: 'l1',
      orderRef: 'W-100',
      name: 'FISH & CHIPS',
      dietaryInfo: 'GLUTEN',
      qty: 2,
      kitchenStatus: 'COOKING',
      kitchenStatusAt: '2026-11-30T04:50:00.000Z',
      byName: 'JANE DOE',
    })
    expect(prisma.staff.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] } },
      select: { id: true, firstName: true, lastName: true },
    })
  })

  it('does not double-count a line repeated across tables and keeps the table cards', async () => {
    prisma.wooOrder.findMany.mockResolvedValue([
      order({
        booking: {
          tables: [
            { setupItem: { assignedNumber: '1' } },
            { setupItem: { assignedNumber: '2' } },
          ],
        },
      }),
    ])

    const res = await GET()
    const body = await res.json()

    expect(body.tables.map((t: { tableNumber: string }) => t.tableNumber)).toEqual(['1', '2'])
    expect(body.tables[0].items).toHaveLength(2)
    expect(body.tables[1].items).toHaveLength(2)
    // l1 qty 2 + l2 qty 1, counted once each, not once per table.
    expect(body.counts).toEqual({ pending: 0, cooking: 2, ready: 1, served: 0, outstanding: 2 })
  })

  it('puts lines without seating into the unassigned bucket', async () => {
    const res = await GET()
    const body = await res.json()
    expect(body.tables).toEqual([])
    expect(body.unassigned).toHaveLength(2)
    expect(body.itemTotals).toEqual([
      { name: 'FISH & CHIPS', qty: 2, dietaryInfo: 'GLUTEN' },
      { name: 'STEAK', qty: 1, dietaryInfo: null },
    ])
  })
})
