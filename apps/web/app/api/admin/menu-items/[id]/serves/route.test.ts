import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, tx, getServerSession, guardAccess } = vi.hoisted(() => {
  const tx = {
    menuItemServe: { update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    menuItemServePricePeriod: { deleteMany: vi.fn(), createMany: vi.fn() },
  }
  return {
    db: {
      menuItem: { findFirst: vi.fn() },
      menuItemServe: { findMany: vi.fn() },
      recipe: { findMany: vi.fn() },
      inventoryItem: { findMany: vi.fn() },
      unitOfMeasure: { findMany: vi.fn() },
      $transaction: vi.fn(),
    },
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess,
}))

import { GET, PUT } from './route'

const params = { params: { id: 'p1' } }

function req(body?: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest
}

const GLASS = { label: 'GLASS', recipeId: 'r1', qty: 1 }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  db.menuItem.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1' })
  db.menuItemServe.findMany.mockResolvedValue([])
  db.recipe.findMany.mockResolvedValue([{ id: 'r1' }])
  db.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', countingUnit: { kind: 'VOLUME' } }])
  db.unitOfMeasure.findMany.mockResolvedValue([{ id: 'u1', kind: 'VOLUME' }])
  db.$transaction.mockImplementation(async (cb: (client: typeof tx) => unknown) => cb(tx))
  tx.menuItemServe.create.mockResolvedValue({ id: 's_new' })
  tx.menuItemServe.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  tx.menuItemServe.updateMany.mockResolvedValue({ count: 0 })
  tx.menuItemServePricePeriod.deleteMany.mockResolvedValue({ count: 0 })
  tx.menuItemServePricePeriod.createMany.mockResolvedValue({ count: 0 })
})

describe('GET /api/admin/menu-items/[id]/serves', () => {
  it('returns live serves with their price periods', async () => {
    const rows = [
      {
        id: 's1',
        label: 'GLASS',
        swiftPosId: 'WINE GLASS',
        price: 12.5,
        pricePeriods: [{ label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' }],
      },
    ]
    db.menuItemServe.findMany.mockResolvedValue(rows)

    const res = await GET(req(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(rows)
    expect(db.menuItemServe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({ pricePeriods: { orderBy: { sortOrder: 'asc' } } }),
      }),
    )
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.menus.view')
  })

  it('is venue-locked for a manager', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v2' } })

    const res = await GET(req(), params)
    expect(res.status).toBe(403)
  })
})

describe('PUT /api/admin/menu-items/[id]/serves', () => {
  it('persists the new serve fields and replaces its price periods', async () => {
    const res = await PUT(
      req({
        serves: [
          {
            ...GLASS,
            swiftPosId: '  WINE GLASS  ',
            price: 12.5,
            pricePeriods: [
              { label: ' happy hour ', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemServe.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuItemId: 'p1',
        venueId: 'v1',
        label: 'GLASS',
        swiftPosId: 'WINE GLASS',
        price: 12.5,
        sortOrder: 0,
      }),
    })
    expect(tx.menuItemServePricePeriod.deleteMany).toHaveBeenCalledWith({
      where: { menuItemServeId: 's_new' },
    })
    expect(tx.menuItemServePricePeriod.createMany).toHaveBeenCalledWith({
      data: [
        {
          menuItemServeId: 's_new',
          label: 'HAPPY HOUR',
          price: 9,
          dayOfWeek: 1,
          fromTime: '16:00',
          toTime: '18:00',
          sortOrder: 0,
        },
      ],
    })
  })

  it('diffs by serve id: updates existing ids, creates new rows, soft-deletes omitted ones', async () => {
    db.menuItemServe.findMany.mockResolvedValueOnce([{ id: 's1' }, { id: 's2' }])

    const res = await PUT(
      req({
        serves: [
          {
            id: 's1',
            ...GLASS,
            swiftPosId: 'GLASS CODE',
            price: 11,
            pricePeriods: [{ price: 8, dayOfWeek: 2, fromTime: '17:00', toTime: null }],
          },
          { label: 'BOTTLE', recipeId: 'r1', qty: 1 },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemServe.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: expect.objectContaining({
        label: 'GLASS',
        swiftPosId: 'GLASS CODE',
        price: 11,
        sortOrder: 0,
        deletedAt: null,
      }),
    })
    expect(tx.menuItemServePricePeriod.deleteMany).toHaveBeenCalledWith({
      where: { menuItemServeId: 's1' },
    })
    expect(tx.menuItemServePricePeriod.createMany).toHaveBeenCalledWith({
      data: [
        {
          menuItemServeId: 's1',
          label: null,
          price: 8,
          dayOfWeek: 2,
          fromTime: '17:00',
          toTime: null,
          sortOrder: 0,
        },
      ],
    })
    expect(tx.menuItemServe.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ label: 'BOTTLE', sortOrder: 1 }),
    })
    expect(tx.menuItemServe.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s2'] } },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('clears an existing serve’s price periods when the payload sends an empty list', async () => {
    db.menuItemServe.findMany.mockResolvedValueOnce([{ id: 's1' }])

    const res = await PUT(req({ serves: [{ id: 's1', ...GLASS, pricePeriods: [] }] }), params)

    expect(res.status).toBe(200)
    expect(tx.menuItemServe.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: expect.objectContaining({ price: null, swiftPosId: null }),
    })
    expect(tx.menuItemServePricePeriod.deleteMany).toHaveBeenCalledWith({
      where: { menuItemServeId: 's1' },
    })
    expect(tx.menuItemServePricePeriod.createMany).not.toHaveBeenCalled()
  })

  it('keeps the old payload shape working (no id, no new fields)', async () => {
    db.menuItemServe.findMany.mockResolvedValueOnce([{ id: 'old' }])

    const res = await PUT(
      req({
        serves: [
          { label: '30ML', method: 'POURED', inventoryItemId: 'i1', qty: 30, uomId: 'u1' },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemServe.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuItemId: 'p1',
        label: '30ML',
        swiftPosId: null,
        price: null,
      }),
    })
    expect(tx.menuItemServePricePeriod.deleteMany).toHaveBeenCalledWith({
      where: { menuItemServeId: 's_new' },
    })
    expect(tx.menuItemServePricePeriod.createMany).not.toHaveBeenCalled()
    expect(tx.menuItemServe.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['old'] } },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('rejects a negative serve price with 400 and writes nothing', async () => {
    const res = await PUT(req({ serves: [{ ...GLASS, price: -1 }] }), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('SERVE PRICE MUST BE A FINITE NUMBER ZERO OR MORE')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an invalid price period with 400 and writes nothing', async () => {
    const res = await PUT(
      req({
        serves: [
          {
            ...GLASS,
            pricePeriods: [{ price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '15:00' }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('PRICE PERIOD TO TIME MUST BE AFTER FROM TIME')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a negative period price with 400', async () => {
    const res = await PUT(
      req({ serves: [{ ...GLASS, pricePeriods: [{ price: -2, dayOfWeek: 1, fromTime: '16:00' }] }] }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('PRICE PERIOD PRICE MUST BE A FINITE NUMBER ZERO OR MORE')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects duplicate (dayOfWeek, fromTime) periods with 400', async () => {
    const res = await PUT(
      req({
        serves: [
          {
            ...GLASS,
            pricePeriods: [
              { price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '17:00' },
              { price: 8, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
            ],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('DUPLICATE PRICE PERIOD')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an unknown serve id with 400', async () => {
    db.menuItemServe.findMany.mockResolvedValueOnce([])
    const res = await PUT(req({ serves: [{ id: 'foreign', ...GLASS }] }), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('A LINKED SERVE IS MISSING')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('keeps the existing unit-mismatch and missing-recipe 400 messages', async () => {
    db.inventoryItem.findMany.mockResolvedValueOnce([{ id: 'i1', countingUnit: { kind: 'COUNT' } }])
    const mismatch = await PUT(
      req({ serves: [{ inventoryItemId: 'i1', qty: 1, uomId: 'u1' }] }),
      params,
    )
    expect(mismatch.status).toBe(400)
    expect((await mismatch.json()).error).toBe(
      'UNIT MISMATCH — THE STOCK ITEM IS COUNT, THE SERVE IS VOLUME',
    )

    db.recipe.findMany.mockResolvedValueOnce([])
    const missing = await PUT(req({ serves: [{ recipeId: 'gone', qty: 1 }] }), params)
    expect(missing.status).toBe(400)
    expect((await missing.json()).error).toBe('A linked recipe is missing')
  })

  it('is venue-locked for a manager', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v2' } })

    const res = await PUT(req({ serves: [] }), params)
    expect(res.status).toBe(403)
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})
