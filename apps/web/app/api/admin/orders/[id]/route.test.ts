import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveCustomer, logOrderEvent, loadOptionGroupsForItems } =
  vi.hoisted(() => ({
    prisma: {
      wooOrder: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      wooOrderItem: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
      menu: { findFirst: vi.fn() },
      $transaction: vi.fn(),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveCustomer: vi.fn(),
    logOrderEvent: vi.fn(),
    loadOptionGroupsForItems: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { DbNull: null } }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/customer-match', () => ({ resolveCustomer }))
vi.mock('@/lib/gift-card-history', () => ({ logOrderEvent }))
vi.mock('@/lib/order-options.server', () => ({ loadOptionGroupsForItems }))

import { PATCH, PUT } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }
const params = { params: { id: 'o1' } }

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

const SIDE_GROUP = {
  id: 'g-side',
  name: 'SIDE',
  minSelect: 1,
  maxSelect: 1,
  sortOrder: 0,
  choices: [
    { id: 'c-fries', name: 'FRIES', priceDelta: 0, isDefault: true, sortOrder: 0 },
    { id: 'c-salad', name: 'SALAD', priceDelta: 3, isDefault: false, sortOrder: 1 },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  resolveCustomer.mockResolvedValue('cust1')
  logOrderEvent.mockResolvedValue(undefined)
  prisma.wooOrder.findFirst.mockResolvedValue({ id: 'o1', venueId: 'v1' })
  prisma.wooOrder.findUnique.mockResolvedValue({ id: 'o1', totalAmount: 26, items: [] })
  prisma.wooOrder.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'o1',
    ...data,
  }))
  prisma.wooOrderItem.findMany.mockResolvedValue([{ id: 'li1' }])
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
  loadOptionGroupsForItems.mockResolvedValue({
    groupsByItem: new Map([['m1', [SIDE_GROUP]]]),
    priceByItem: new Map([['m1', 18]]),
    missingItemIds: [],
  })
})

describe('PUT /api/admin/orders/[id] options', () => {
  it('re-validates, stores the snapshot and folds the upcharge into the line price', async () => {
    const res = await PUT(
      req({
        items: [
          {
            id: 'li1',
            menuItemId: 'm1',
            qty: 2,
            unitPrice: 10,
            options: [
              { groupId: 'g-side', groupName: 'SIDE', choiceId: 'c-salad', choiceName: 'SALAD', priceDelta: 3 },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.wooOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'li1' },
      data: expect.objectContaining({
        qty: 2,
        unitPrice: 13,
        options: [
          { groupId: 'g-side', groupName: 'SIDE', choiceId: 'c-salad', choiceName: 'SALAD', priceDelta: 3 },
        ],
      }),
    })
    expect(prisma.wooOrder.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { totalAmount: 26 },
    })
  })

  it('returns 422 and writes nothing when a choice is unknown', async () => {
    const res = await PUT(
      req({
        items: [
          {
            id: 'li1',
            menuItemId: 'm1',
            qty: 1,
            unitPrice: 10,
            options: [
              { groupId: 'g-side', groupName: 'SIDE', choiceId: 'c-nope', choiceName: 'NOPE', priceDelta: 0 },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(422)
    expect((await res.json()).violations[0].message).toBe('SIDE — UNKNOWN OPTION: NOPE')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.wooOrderItem.update).not.toHaveBeenCalled()
  })

  it('clears the snapshot when a product has no option groups', async () => {
    loadOptionGroupsForItems.mockResolvedValue({
      groupsByItem: new Map(),
      priceByItem: new Map(),
      missingItemIds: [],
    })

    const res = await PUT(
      req({ items: [{ id: 'li1', menuItemId: 'm1', qty: 1, unitPrice: 10, options: [] }] }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.wooOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'li1' },
      data: expect.objectContaining({ unitPrice: 10, options: null }),
    })
  })

  it('leaves a line untouched when the payload omits options', async () => {
    prisma.wooOrderItem.findMany.mockResolvedValue([
      {
        id: 'li1',
        unitPrice: 13,
        options: [
          { groupId: 'g-side', groupName: 'SIDE', choiceId: 'c-salad', choiceName: 'SALAD', priceDelta: 3 },
        ],
      },
    ])

    const res = await PUT(
      req({ items: [{ id: 'li1', menuItemId: 'm1', qty: 2, unitPrice: 13 }] }),
      params,
    )

    expect(res.status).toBe(200)
    const data = prisma.wooOrderItem.update.mock.calls[0][0].data
    expect(data.unitPrice).toBe(13)
    expect(data.options).toBeUndefined()
  })

  it('falls back to the product price when unitPrice is null and an option has an upcharge', async () => {
    const res = await PUT(
      req({
        items: [
          {
            id: 'li1',
            menuItemId: 'm1',
            qty: 1,
            unitPrice: null,
            options: [
              { groupId: 'g-side', groupName: 'SIDE', choiceId: 'c-salad', choiceName: 'SALAD', priceDelta: 3 },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.wooOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'li1' },
      data: expect.objectContaining({ unitPrice: 21 }),
    })
  })

  it('rejects a product that is not in the order venue', async () => {
    loadOptionGroupsForItems.mockResolvedValue({
      groupsByItem: new Map(),
      priceByItem: new Map(),
      missingItemIds: ['m1'],
    })

    const res = await PUT(
      req({ items: [{ id: 'li1', menuItemId: 'm1', qty: 1, unitPrice: 10, options: [] }] }),
      params,
    )

    expect(res.status).toBe(422)
    expect((await res.json()).violations[0].message).toContain('NOT FOUND IN THIS VENUE')
  })
})

describe('PATCH /api/admin/orders/[id] serving hours (#470)', () => {
  // 2026-11-12 is a Thursday (dayOfWeek 4).
  const LUNCH_MENU = {
    id: 'menu1',
    name: 'LUNCH',
    servingWindows: [{ dayOfWeek: 4, fromTime: '11:30', toTime: '14:30' }],
  }
  const ORDER = {
    id: 'o1',
    venueId: 'v1',
    menuId: 'menu1',
    serviceDate: new Date('2026-11-12T00:00:00.000Z'),
    serviceTime: '12:00',
  }

  beforeEach(() => {
    prisma.wooOrder.findFirst.mockResolvedValue({
      ...ORDER,
      serviceTime: '12:00',
      status: 'PENDING',
      opStatus: 'NEW',
      paymentStatus: 'UNPAID',
    })
    prisma.menu.findFirst.mockResolvedValue(LUNCH_MENU)
  })

  it('blocks moving the order time outside the menu serving window', async () => {
    const res = await PATCH(req({ serviceTime: '15:00' }), params)

    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'Order breaks the menu rules',
      violations: [
        {
          kind: 'OUTSIDE_SERVING_HOURS',
          message: 'LUNCH IS NOT SERVED AT 15:00 (THU 11:30–14:30)',
        },
      ],
    })
    expect(prisma.wooOrder.update).not.toHaveBeenCalled()
  })

  it('blocks moving the order date to a day the menu is not served', async () => {
    const res = await PATCH(req({ serviceDate: '2026-11-14' }), params)

    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error).toBe('Order breaks the menu rules')
    expect(body.violations[0]).toEqual({
      kind: 'OUTSIDE_SERVING_HOURS',
      message: 'LUNCH IS NOT SERVED AT 12:00 (THU 11:30–14:30)',
    })
    expect(prisma.menu.findFirst).toHaveBeenCalledWith({
      where: { id: 'menu1', venueId: 'v1', deletedAt: null },
      include: { servingWindows: { orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }] } },
    })
    expect(prisma.wooOrder.update).not.toHaveBeenCalled()
  })

  it('allows a reschedule/time inside the serving window', async () => {
    const res = await PATCH(req({ serviceTime: '13:00' }), params)

    expect(res.status).toBe(200)
    expect(prisma.wooOrder.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { serviceTime: '13:00' },
    })
  })

  it('skips the serving check when the date is cleared or the order has no menu', async () => {
    const cleared = await PATCH(req({ serviceDate: null }), params)
    expect(cleared.status).toBe(200)
    expect(prisma.menu.findFirst).not.toHaveBeenCalled()

    prisma.wooOrder.findFirst.mockResolvedValue({
      ...ORDER,
      menuId: null,
      serviceTime: '12:00',
      status: 'PENDING',
      opStatus: 'NEW',
      paymentStatus: 'UNPAID',
    })
    const noMenu = await PATCH(req({ serviceTime: '15:00' }), params)
    expect(noMenu.status).toBe(200)
    expect(prisma.menu.findFirst).not.toHaveBeenCalled()
  })
})
