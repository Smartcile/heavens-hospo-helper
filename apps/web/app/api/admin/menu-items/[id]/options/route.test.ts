import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { db, tx, getServerSession, guardAccess } = vi.hoisted(() => {
  const tx = {
    menuItemOptionGroup: { update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    menuItemOptionChoice: { update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  }
  return {
    db: {
      menuItem: { findFirst: vi.fn(), findMany: vi.fn() },
      menuItemOptionChoice: { findMany: vi.fn() },
      recipe: { findMany: vi.fn() },
      inventoryItem: { findMany: vi.fn() },
      unitOfMeasure: { findMany: vi.fn() },
      menuItemOptionGroup: { findMany: vi.fn() },
      $transaction: vi.fn(),
    },
    tx,
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { GET, PUT } from './route'

const params = { params: { id: 'p1' } }

function req(body?: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  db.menuItem.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1', name: 'BURGER', swiftPosId: null })
  db.menuItem.findMany.mockResolvedValue([])
  db.menuItemOptionChoice.findMany.mockResolvedValue([])
  db.recipe.findMany.mockResolvedValue([])
  db.inventoryItem.findMany.mockResolvedValue([])
  db.unitOfMeasure.findMany.mockResolvedValue([])
  db.menuItemOptionGroup.findMany.mockResolvedValue([])
  db.$transaction.mockImplementation(async (cb: (client: typeof tx) => unknown) => cb(tx))
  tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
  tx.menuItemOptionGroup.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  tx.menuItemOptionChoice.create.mockResolvedValue({ id: 'c_new' })
  tx.menuItemOptionChoice.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }))
})

describe('GET /api/admin/menu-items/[id]/options', () => {
  it('returns the product’s live groups and choices', async () => {
    const groups = [{ id: 'g1', name: 'SIDE', choices: [{ id: 'c1', name: 'FRIES' }] }]
    db.menuItemOptionGroup.findMany.mockResolvedValue(groups)

    const res = await GET(req(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(groups)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.menus.view')
  })

  it('returns each choice’s action (#666 Phase 3)', async () => {
    const groups = [
      {
        id: 'g1',
        name: 'FRIES',
        choices: [
          { id: 'c1', name: 'NO FRIES', action: 'REMOVE', priceDelta: -2 },
          { id: 'c2', name: 'FRIES', action: null, priceDelta: 0 },
        ],
      },
    ]
    db.menuItemOptionGroup.findMany.mockResolvedValue(groups)
    const res = await GET(req(), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body[0].choices[0]).toMatchObject({ action: 'REMOVE', priceDelta: -2 })
    expect(body[0].choices[1]).toMatchObject({ action: null })
  })

  it('is venue-locked for a manager', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v2' } })

    const res = await GET(req(), params)
    expect(res.status).toBe(403)
  })
})

describe('PUT /api/admin/menu-items/[id]/options', () => {
  it('rejects an invalid max select', async () => {
    const res = await PUT(
      req({ groups: [{ name: 'SIDE', minSelect: 1, maxSelect: 3, choices: [{ name: 'FRIES' }] }] }),
      params,
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/MAX SELECT CANNOT EXCEED THE NUMBER OF CHOICES/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects more than one default in a single-select group', async () => {
    const res = await PUT(
      req({
        groups: [
          {
            name: 'SIDE',
            minSelect: 1,
            maxSelect: 1,
            choices: [
              { name: 'FRIES', isDefault: true },
              { name: 'SALAD', isDefault: true },
            ],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/ONLY ONE DEFAULT CHOICE/)
  })

  it('is venue-locked for a manager', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u2', role: 'MANAGER', venueId: 'v2' } })

    const res = await PUT(req({ groups: [] }), params)
    expect(res.status).toBe(403)
  })

  it('soft-deletes removed rows and revives soft-deleted rows by name', async () => {
    db.menuItemOptionGroup.findMany
      .mockResolvedValueOnce([
        {
          id: 'g1',
          name: 'SIDE',
          deletedAt: null,
          choices: [{ id: 'c1', name: 'FRIES', deletedAt: null }],
        },
        { id: 'g2', name: 'OLD', deletedAt: null, choices: [] },
        {
          id: 'g3',
          name: 'SAUCE',
          deletedAt: new Date('2026-01-01'),
          choices: [{ id: 'c3', name: 'GRAVY', deletedAt: new Date('2026-01-01') }],
        },
      ])
      .mockResolvedValueOnce([])

    const res = await PUT(
      req({
        groups: [
          { id: 'g1', name: 'SIDE', minSelect: 1, maxSelect: 1, choices: [{ id: 'c1', name: 'FRIES' }] },
          { name: 'SAUCE', minSelect: 0, maxSelect: 1, choices: [{ name: 'GRAVY' }] },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    // Existing live rows are updated in place (no recreate).
    expect(tx.menuItemOptionGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'g1' } }),
    )
    // A soft-deleted group + choice are revived, not created.
    expect(tx.menuItemOptionGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'g3' },
        data: expect.objectContaining({ deletedAt: null }),
      }),
    )
    expect(tx.menuItemOptionChoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c3' },
        data: expect.objectContaining({ deletedAt: null }),
      }),
    )
    expect(tx.menuItemOptionGroup.create).not.toHaveBeenCalled()
    expect(tx.menuItemOptionChoice.create).not.toHaveBeenCalled()
    // The group that was not in the payload (and its choices) is soft-deleted.
    expect(tx.menuItemOptionChoice.updateMany).toHaveBeenCalledWith({
      where: { groupId: { in: ['g2'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(tx.menuItemOptionGroup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['g2'] } },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('creates a brand-new group and its choices', async () => {
    tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
    tx.menuItemOptionChoice.create.mockResolvedValueOnce({ id: 'c_new' })

    const res = await PUT(
      req({
        groups: [
          { name: 'COOKING', minSelect: 1, maxSelect: 1, choices: [{ name: 'RARE' }] },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemOptionGroup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ menuItemId: 'p1', name: 'COOKING', minSelect: 1, maxSelect: 1 }),
    })
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ groupId: 'g_new', name: 'RARE', priceDelta: 0 }),
    })
  })

  it('persists the quantity basis and component target fields (#461/#467)', async () => {
    db.menuItem.findMany.mockResolvedValue([{ id: 'child' }])
    db.recipe.findMany.mockResolvedValue([{ id: 'r1' }])
    db.inventoryItem.findMany.mockResolvedValue([{ id: 'i1' }])
    db.unitOfMeasure.findMany.mockResolvedValue([{ id: 'u1' }])
    tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
    tx.menuItemOptionChoice.create.mockResolvedValue({ id: 'c_new' })

    const res = await PUT(
      req({
        groups: [
          {
            name: 'MAIN',
            minSelect: 1,
            maxSelect: 3,
            quantityBasis: 'PER_COVER',
            choices: [
              { name: 'STEAK', menuItemId: 'child', componentQty: 2, swiftPosCode: 'plu steak' },
              { name: 'SAUCE', recipeId: 'r1', componentQty: 0.5 },
              { name: 'FRIES', inventoryItemId: 'i1', qty: 150, uomId: 'u1' },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(db.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['child'] }, venueId: 'v1', deletedAt: null } }),
    )
    expect(tx.menuItemOptionGroup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ quantityBasis: 'PER_COVER' }),
    })
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuItemId: 'child',
        recipeId: null,
        inventoryItemId: null,
        componentQty: 2,
        swiftPosCode: 'PLU STEAK',
      }),
    })
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ recipeId: 'r1', componentQty: 0.5, menuItemId: null }),
    })
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ inventoryItemId: 'i1', qty: 150, uomId: 'u1' }),
    })
  })

  it('venue-rejects a component target that is missing from the acting venue', async () => {
    db.menuItem.findMany.mockResolvedValue([])
    const res = await PUT(
      req({
        groups: [
          {
            name: 'MAIN',
            minSelect: 1,
            maxSelect: 1,
            choices: [{ name: 'STEAK', menuItemId: 'foreign-child' }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/LINKED PRODUCT IS MISSING/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('persists a REMOVE action with its component target and negative delta (#666 Phase 3)', async () => {
    db.inventoryItem.findMany.mockResolvedValue([{ id: 'i-fries' }])
    tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
    tx.menuItemOptionChoice.create.mockResolvedValue({ id: 'c_new' })

    const res = await PUT(
      req({
        groups: [
          {
            name: 'FRIES',
            minSelect: 0,
            maxSelect: 1,
            choices: [
              {
                name: 'NO FRIES',
                action: 'REMOVE',
                priceDelta: -2,
                inventoryItemId: 'i-fries',
                qty: 1,
              },
            ],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'NO FRIES',
        action: 'REMOVE',
        priceDelta: -2,
        inventoryItemId: 'i-fries',
        recipeId: null,
        menuItemId: null,
      }),
    })
  })

  it('rejects a REMOVE choice with no component target without writing', async () => {
    const res = await PUT(
      req({
        groups: [
          {
            name: 'FRIES',
            minSelect: 0,
            maxSelect: 1,
            choices: [{ name: 'NO FRIES', action: 'REMOVE', priceDelta: -2 }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/REMOVE CHOICES NEED A COMPONENT TARGET/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('keeps legacy payloads working: omitted action = ADD, stored as null, and negative ADD delta floors to 0', async () => {
    tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
    tx.menuItemOptionChoice.create.mockResolvedValue({ id: 'c_new' })

    const res = await PUT(
      req({
        groups: [
          {
            name: 'FRIES',
            minSelect: 0,
            maxSelect: 1,
            choices: [{ name: 'FRIES', priceDelta: -5 }],
          },
        ],
      }),
      params,
    )

    expect(res.status).toBe(200)
    expect(tx.menuItemOptionChoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'FRIES', action: null, priceDelta: 0 }),
    })
  })

  it('rejects more than one component target on a choice', async () => {
    const res = await PUT(
      req({
        groups: [
          {
            name: 'MAIN',
            minSelect: 1,
            maxSelect: 1,
            choices: [{ name: 'STEAK', menuItemId: 'child', recipeId: 'r1' }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/ONE COMPONENT TARGET/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a duplicate swiftPosCode within the product without writing (#667)', async () => {
    const res = await PUT(
      req({
        groups: [
          {
            name: 'SIDE',
            minSelect: 0,
            maxSelect: 1,
            choices: [
              { name: 'FRIES', swiftPosCode: 'plu fries' },
              { name: 'SALAD', swiftPosCode: 'PLU FRIES' },
            ],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/MORE THAN ONE CHOICE IN THIS PRODUCT/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a swiftPosCode already used by a live choice on another venue product (#667)', async () => {
    db.menuItemOptionChoice.findMany.mockResolvedValue([
      {
        id: 'c-other',
        name: 'FRIES',
        swiftPosCode: 'PLU FRIES',
        group: { name: 'SIDE', menuItem: { id: 'p2', name: 'WRAP' } },
      },
    ])
    const res = await PUT(
      req({
        groups: [
          {
            name: 'SIDE',
            minSelect: 0,
            maxSelect: 1,
            choices: [{ name: 'SMALL FRIES', swiftPosCode: 'plu fries' }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/ALREADY USED BY CHOICE/)
    expect(body.error).toContain('WRAP')
    expect(db.menuItemOptionChoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deletedAt: null,
          group: {
            deletedAt: null,
            menuItem: { venueId: 'v1', deletedAt: null, id: { not: 'p1' } },
          },
        }),
      }),
    )
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a swiftPosCode colliding with a live product swiftPosId (#667)', async () => {
    db.menuItem.findMany.mockImplementation(
      ({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          Array.isArray(where.id) ? [] : [{ id: 'p2', name: 'FRIES', swiftPosId: 'PLU FRIES' }],
        ),
    )
    const res = await PUT(
      req({
        groups: [
          {
            name: 'SIDE',
            minSelect: 0,
            maxSelect: 1,
            choices: [{ name: 'FRIES', swiftPosCode: 'PLU FRIES' }],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/MATCHES THE SWIFTPOS CODE OF PRODUCT FRIES/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('accepts distinct live option codes (#667)', async () => {
    tx.menuItemOptionGroup.create.mockResolvedValue({ id: 'g_new' })
    tx.menuItemOptionChoice.create.mockResolvedValue({ id: 'c_new' })
    const res = await PUT(
      req({
        groups: [
          {
            name: 'SIDE',
            minSelect: 0,
            maxSelect: 1,
            choices: [
              { name: 'FRIES', swiftPosCode: 'PLU FRIES' },
              { name: 'SALAD', swiftPosCode: 'PLU SALAD' },
            ],
          },
        ],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(db.$transaction).toHaveBeenCalledTimes(1)
  })
})
