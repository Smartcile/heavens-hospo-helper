import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, venueFromApiKey } = vi.hoisted(() => ({
  prisma: {
    service: { findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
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

function service(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc1',
    name: 'FRIDAY MENU',
    description: null,
    wooCategoryId: '42',
    wooCategoryName: 'LEGACY MENU',
    requiresBooking: false,
    slots: [{ dayOfWeek: 5, startTime: '17:00', endTime: '21:00', maxCovers: 20 }],
    exceptions: [
      {
        date: new Date('2026-12-18T00:00:00.000Z'),
        closed: true,
        startTime: null,
        endTime: null,
        maxCovers: null,
      },
    ],
    menus: [],
    ...overrides,
  }
}

describe('GET /api/public/config attached service menus (#471)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    venueFromApiKey.mockResolvedValue({ id: 'v1', name: 'TEST VENUE', timezone: 'Pacific/Auckland' })
    prisma.venue.findUnique.mockResolvedValue({
      giftCardWooCategoryId: null,
      giftCardWooCategoryName: null,
    })
  })

  it('serialises live attached menus ordered by Menu.sortOrder, name and keeps the legacy Woo fields', async () => {
    prisma.service.findMany.mockResolvedValue([
      service({
        menus: [
          link({ id: 'm-dinner', name: 'DINNER', sortOrder: 1 }),
          link({ id: 'm-brunch', name: 'BRUNCH', sortOrder: 1 }),
          link({
            id: 'm-set',
            name: 'SET MENU',
            description: 'THREE COURSES',
            minPax: 20,
            maxPax: 80,
            pricingMode: 'PER_PERSON',
            pricePerPerson: 65,
            sortOrder: 0,
          }),
        ],
      }),
    ])

    const res = await GET(
      new NextRequest('http://localhost/api/public/config', {
        headers: { Authorization: 'Bearer ho_test' },
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.services).toHaveLength(1)
    expect(body.services[0]).toMatchObject({
      id: 'svc1',
      name: 'FRIDAY MENU',
      wooCategoryId: '42',
      wooCategoryName: 'LEGACY MENU',
      exceptions: [
        {
          date: '2026-12-18',
          closed: true,
          startTime: null,
          endTime: null,
          maxCovers: null,
        },
      ],
    })
    expect(body.services[0].menus).toEqual([
      {
        id: 'm-set',
        name: 'SET MENU',
        description: 'THREE COURSES',
        minPax: 20,
        maxPax: 80,
        pricingMode: 'PER_PERSON',
        pricePerPerson: 65,
      },
      {
        id: 'm-brunch',
        name: 'BRUNCH',
        description: null,
        minPax: null,
        maxPax: null,
        pricingMode: null,
        pricePerPerson: null,
      },
      {
        id: 'm-dinner',
        name: 'DINNER',
        description: null,
        minPax: null,
        maxPax: null,
        pricingMode: null,
        pricePerPerson: null,
      },
    ])
  })

  it('excludes inactive menus, soft-deleted menus, cross-venue rows and dead links', async () => {
    prisma.service.findMany.mockResolvedValue([
      service({
        menus: [
          link({ id: 'm-live', name: 'LIVE' }),
          link({ id: 'm-off', name: 'INACTIVE', isActive: false }),
          link({ id: 'm-gone', name: 'DELETED', deletedAt: new Date('2026-12-01') }),
          link({ id: 'm-foreign', name: 'FOREIGN', venueId: 'v2' }),
          link({ id: 'm-link-gone', name: 'LINK GONE' }, { deletedAt: new Date('2026-12-01') }),
        ],
      }),
    ])

    const res = await GET(
      new NextRequest('http://localhost/api/public/config', {
        headers: { Authorization: 'Bearer ho_test' },
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.services[0].menus.map((m: { id: string }) => m.id)).toEqual(['m-live'])
  })

  it('returns 401 without a valid API key', async () => {
    venueFromApiKey.mockResolvedValue(null)

    const res = await GET(new NextRequest('http://localhost/api/public/config'))

    expect(res.status).toBe(401)
    expect(prisma.service.findMany).not.toHaveBeenCalled()
  })

  it('serves the venue gift-card category link for the WordPress plugin (#608)', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      giftCardWooCategoryId: '42',
      giftCardWooCategoryName: 'GIFT CARDS',
    })
    prisma.service.findMany.mockResolvedValue([])

    const res = await GET(
      new NextRequest('http://localhost/api/public/config', {
        headers: { Authorization: 'Bearer ho_test' },
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.giftCardCategoryId).toBe('42')
    expect(body.giftCardCategoryName).toBe('GIFT CARDS')
  })

  it('serves null gift-card fields when the venue has no category linked (#608)', async () => {
    prisma.service.findMany.mockResolvedValue([])

    const res = await GET(
      new NextRequest('http://localhost/api/public/config', {
        headers: { Authorization: 'Bearer ho_test' },
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.giftCardCategoryId).toBeNull()
    expect(body.giftCardCategoryName).toBeNull()
  })
})
