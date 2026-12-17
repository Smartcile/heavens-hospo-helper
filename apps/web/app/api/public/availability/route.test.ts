import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, venueFromApiKey } = vi.hoisted(() => ({
  prisma: {
    service: { findMany: vi.fn() },
    wooOrder: { findMany: vi.fn() },
    booking: { findMany: vi.fn() },
  },
  venueFromApiKey: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/public-api', () => ({ venueFromApiKey }))

import { GET } from './route'

function link(menu: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    sortOrder: 0,
    deletedAt: null,
    menu: {
      id: 'm1',
      name: 'MENU',
      description: null,
      minPax: null,
      maxPax: null,
      pricingMode: null,
      pricePerPerson: null,
      sortOrder: 0,
      isActive: true,
      deletedAt: null,
      venueId: 'v1',
      ...menu,
    },
    ...extra,
  }
}

// 2026-12-14 is a Monday; 2026-12-15 is a Tuesday.
function mondayService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc1',
    name: 'FRIDAY MENU',
    wooCategoryName: 'LEGACY MENU',
    requiresBooking: false,
    slots: [{ dayOfWeek: 1, startTime: '17:00', endTime: '21:00', maxCovers: 20 }],
    exceptions: [],
    menus: [
      link({ id: 'm-live', name: 'DINNER', sortOrder: 1, description: 'EVENING' }),
      link({ id: 'm-inactive', name: 'INACTIVE', isActive: false }),
      link({ id: 'm-deleted', name: 'DELETED', deletedAt: new Date('2026-12-01') }),
      link({ id: 'm-foreign', name: 'FOREIGN', venueId: 'v2' }),
      link({ id: 'm-link-gone', name: 'LINK GONE' }, { deletedAt: new Date('2026-12-01') }),
    ],
    ...overrides,
  }
}

function availabilityReq(date: string) {
  return new NextRequest(`http://localhost/api/public/availability?date=${date}&party=4`, {
    headers: { Authorization: 'Bearer ho_test' },
  })
}

describe('GET /api/public/availability attached service menus (#471)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    venueFromApiKey.mockResolvedValue({ id: 'v1', name: 'TEST VENUE', timezone: 'Pacific/Auckland' })
    prisma.wooOrder.findMany.mockResolvedValue([])
    prisma.booking.findMany.mockResolvedValue([])
  })

  it('serialises live attached menus, excludes inactive/deleted/cross-venue rows, keeps menuName', async () => {
    prisma.service.findMany.mockResolvedValue([mondayService()])

    const res = await GET(availabilityReq('2026-12-14'))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.services).toHaveLength(1)
    expect(body.services[0]).toMatchObject({
      serviceId: 'svc1',
      serviceName: 'FRIDAY MENU',
      menuName: 'LEGACY MENU',
      requiresBooking: false,
      closed: false,
      menus: [
        {
          id: 'm-live',
          name: 'DINNER',
          description: 'EVENING',
          minPax: null,
          maxPax: null,
          pricingMode: null,
          pricePerPerson: null,
        },
      ],
    })
    expect(body.services[0].slots).toEqual([
      {
        startTime: '17:00',
        endTime: '21:00',
        maxCovers: 20,
        usedCovers: 0,
        remaining: 20,
        available: true,
      },
    ])
    expect(prisma.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', isActive: true, deletedAt: null },
      }),
    )
  })

  it('reports a closed exception date as closed and offers none of its menus', async () => {
    prisma.service.findMany.mockResolvedValue([
      mondayService({
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: true,
            startTime: null,
            endTime: null,
            maxCovers: null,
          },
        ],
      }),
    ])

    const res = await GET(availabilityReq('2026-12-15'))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.services[0]).toMatchObject({
      serviceId: 'svc1',
      closed: true,
      menus: [],
      slots: [],
    })
  })

  it('honours an open exception override window and still offers the service menus', async () => {
    prisma.service.findMany.mockResolvedValue([
      mondayService({
        exceptions: [
          {
            date: new Date('2026-12-15T00:00:00.000Z'),
            closed: false,
            startTime: '12:00',
            endTime: '14:00',
            maxCovers: 8,
          },
        ],
      }),
    ])

    const res = await GET(availabilityReq('2026-12-15'))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.services[0].closed).toBe(false)
    expect(body.services[0].slots).toEqual([
      {
        startTime: '12:00',
        endTime: '14:00',
        maxCovers: 8,
        usedCovers: 0,
        remaining: 8,
        available: true,
      },
    ])
    expect(body.services[0].menus.map((m: { id: string }) => m.id)).toEqual(['m-live'])
  })
})
