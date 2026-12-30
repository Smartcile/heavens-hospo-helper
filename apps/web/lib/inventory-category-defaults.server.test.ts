import { describe, it, expect, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import {
  BUILT_IN_INVENTORY_CATEGORIES,
  BUILT_IN_INVENTORY_CATEGORY_NAMES,
  MADE_PREP_CATEGORY_NAME,
  ensureBuiltInInventoryCategories,
  ensureMadePrepCategory,
} from '@/lib/inventory-category-defaults.server'

vi.mock('@hospo-ops/db', () => ({ prisma: {} }))

function categoryClient(overrides: {
  findMany?: ReturnType<typeof vi.fn>
  create?: ReturnType<typeof vi.fn>
}) {
  return {
    inventoryCategory: {
      findMany: overrides.findMany ?? vi.fn(),
      create: overrides.create ?? vi.fn(),
    },
  } as unknown as Pick<Prisma.TransactionClient, 'inventoryCategory'>
}

describe('ensureBuiltInInventoryCategories', () => {
  it('creates only the missing built-in categories', async () => {
    const client = categoryClient({
      findMany: vi.fn().mockResolvedValue([{ name: 'BEER' }]),
      create: vi.fn().mockResolvedValue({}),
    })
    await ensureBuiltInInventoryCategories(client)
    const create = client.inventoryCategory.create as unknown as ReturnType<typeof vi.fn>
    expect(create).toHaveBeenCalledTimes(BUILT_IN_INVENTORY_CATEGORIES.length - 1)
    const names = create.mock.calls.map(
      (call) => (call[0] as { data: { name: string } }).data.name,
    )
    expect(names).not.toContain('BEER')
    expect(client.inventoryCategory.findMany).toHaveBeenCalledWith({
      where: { name: { in: BUILT_IN_INVENTORY_CATEGORY_NAMES }, deletedAt: null },
    })
  })

  it('creates every built-in category when none exist', async () => {
    const client = categoryClient({
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({}),
    })
    await ensureBuiltInInventoryCategories(client)
    expect(client.inventoryCategory.create).toHaveBeenCalledTimes(
      BUILT_IN_INVENTORY_CATEGORIES.length,
    )
    expect(client.inventoryCategory.create).toHaveBeenCalledWith({
      data: {
        name: 'BEER',
        tab: 'BEVERAGE',
        showDeepFields: true,
        showEquipmentFields: false,
        isBuiltIn: true,
        venueId: null,
      },
    })
    expect(BUILT_IN_INVENTORY_CATEGORIES.some((c) => c.name === MADE_PREP_CATEGORY_NAME)).toBe(true)
  })
})

describe('ensureMadePrepCategory', () => {
  it('returns the existing global MADE / PREP category without creating one', async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: 'cat-made', name: 'MADE / PREP' })
    const create = vi.fn()
    const client = {
      inventoryCategory: { findFirst, create },
    } as unknown as Pick<Prisma.TransactionClient, 'inventoryCategory'>

    expect(await ensureMadePrepCategory(client)).toEqual({ id: 'cat-made', name: 'MADE / PREP' })
    expect(findFirst).toHaveBeenCalledWith({
      where: { name: 'MADE / PREP', venueId: null, deletedAt: null },
      select: { id: true, name: true },
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('creates the built-in MADE / PREP category when missing', async () => {
    const findFirst = vi.fn().mockResolvedValue(null)
    const create = vi.fn().mockResolvedValue({ id: 'cat-new', name: 'MADE / PREP' })
    const client = {
      inventoryCategory: { findFirst, create },
    } as unknown as Pick<Prisma.TransactionClient, 'inventoryCategory'>

    expect(await ensureMadePrepCategory(client)).toEqual({ id: 'cat-new', name: 'MADE / PREP' })
    expect(create).toHaveBeenCalledWith({
      data: {
        name: 'MADE / PREP',
        tab: 'FOOD',
        showDeepFields: true,
        showEquipmentFields: false,
        isBuiltIn: true,
        venueId: null,
      },
      select: { id: true, name: true },
    })
  })
})
