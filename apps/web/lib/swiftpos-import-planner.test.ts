import { describe, it, expect } from 'vitest'
import {
  normaliseImportPrice,
  planProductImports,
  resolveImportLocalName,
  suggestInventoryCategoryId,
  suggestLocalName,
  type ProductImportContext,
  type ProductImportRowInput,
  type ProductImportTarget,
} from '@/lib/swiftpos-import-planner'

function row(
  over: Partial<ProductImportRowInput> & { inventoryCode: string; target: ProductImportTarget },
): ProductImportRowInput {
  return {
    description: over.inventoryCode,
    price: 12,
    category: 'BEER',
    masterGroupName: 'BEVERAGE',
    printGroupName: 'BAR',
    active: true,
    discontinued: false,
    ...over,
  }
}

function ctx(over: Partial<ProductImportContext> = {}): ProductImportContext {
  return {
    menuItems: [],
    recipes: [],
    inventoryItems: [],
    categories: [{ id: 'cat-beer', name: 'BEER', isActive: true }],
    ...over,
  }
}

describe('suggestLocalName / normaliseImportPrice', () => {
  it('collapses whitespace, uppercases and falls back to the SwiftPOS code', () => {
    expect(suggestLocalName({ description: '  side   salad ', inventoryCode: 'SAL' })).toBe(
      'SIDE SALAD',
    )
    expect(suggestLocalName({ description: '', inventoryCode: '  code   one ' })).toBe('CODE ONE')
    expect(suggestLocalName({ description: '   ', inventoryCode: 'x' })).toBe('X')
  })

  it('copies finite non-negative prices and defaults everything else to 0', () => {
    expect(normaliseImportPrice(12.5)).toBe(12.5)
    expect(normaliseImportPrice('15.50')).toBe(15.5)
    expect(normaliseImportPrice(0)).toBe(0)
    expect(normaliseImportPrice(-1)).toBe(0)
    expect(normaliseImportPrice(Number.NaN)).toBe(0)
    expect(normaliseImportPrice(Number.POSITIVE_INFINITY)).toBe(0)
    expect(normaliseImportPrice(null)).toBe(0)
    expect(normaliseImportPrice('')).toBe(0)
  })
})

describe('planProductImports — ready rows', () => {
  it('plans a RECIPE import as READY with the local name and normalised price', () => {
    const plan = planProductImports(
      [row({ inventoryCode: 'HEINEKEN', description: '  heineken  ', price: 9.5, target: 'RECIPE' })],
      ctx(),
    )
    expect(plan.rows[0]).toMatchObject({
      index: 0,
      inventoryCode: 'HEINEKEN',
      localName: 'HEINEKEN',
      target: 'RECIPE',
      price: 9.5,
      categoryId: null,
      status: 'READY',
      conflicts: [],
      warnings: [],
    })
    expect(plan.counts).toEqual({ total: 1, ready: 1, conflict: 0, recipes: 1, stock: 0, retail: 0 })
    expect(plan.conflicts).toEqual([])
    expect(plan.canApply).toBe(true)
  })

  it('plans a STOCK import as READY when the category is valid', () => {
    const plan = planProductImports(
      [
        row({
          inventoryCode: 'SALAD',
          description: 'Side salad',
          target: 'STOCK',
          categoryId: 'cat-beer',
        }),
      ],
      ctx(),
    )
    expect(plan.rows[0]).toMatchObject({
      localName: 'SIDE SALAD',
      target: 'STOCK',
      categoryId: 'cat-beer',
      status: 'READY',
      conflicts: [],
    })
    expect(plan.counts).toEqual({ total: 1, ready: 1, conflict: 0, recipes: 0, stock: 1, retail: 0 })
    expect(plan.canApply).toBe(true)
  })

  it('plans a RETAIL import as READY with a valid category and counts it', () => {
    const plan = planProductImports(
      [
        row({
          inventoryCode: 'BAIT',
          description: 'Bait pack',
          target: 'RETAIL',
          categoryId: 'cat-beer',
        }),
      ],
      ctx(),
    )
    expect(plan.rows[0]).toMatchObject({
      localName: 'BAIT PACK',
      target: 'RETAIL',
      categoryId: 'cat-beer',
      status: 'READY',
      conflicts: [],
    })
    expect(plan.counts).toEqual({ total: 1, ready: 1, conflict: 0, recipes: 0, stock: 0, retail: 1 })
    expect(plan.canApply).toBe(true)
  })

  it('uses an edited localName (trimmed/UPPERCASE) and falls back to the suggestion when blank', () => {
    expect(
      resolveImportLocalName({ localName: '  custom   name ', description: 'Ignored', inventoryCode: 'X' }),
    ).toBe('CUSTOM NAME')
    expect(
      resolveImportLocalName({ localName: '   ', description: 'fallback name', inventoryCode: 'X' }),
    ).toBe('FALLBACK NAME')

    const plan = planProductImports(
      [
        row({ inventoryCode: 'BAIT', description: 'Bait', localName: '  live   bait ', target: 'RETAIL', categoryId: 'cat-beer' }),
        row({ inventoryCode: 'TACKLE', description: 'Tackle box', localName: '', target: 'RECIPE' }),
      ],
      ctx(),
    )
    expect(plan.rows[0].localName).toBe('LIVE BAIT')
    expect(plan.rows[1].localName).toBe('TACKLE BOX')
    // An edited name drives the name conflicts too.
    const conflict = planProductImports(
      [row({ inventoryCode: 'NEW', description: 'Something', localName: 'side salad', target: 'RETAIL', categoryId: 'cat-beer' })],
      ctx({ inventoryItems: [{ id: 'i1', name: 'SIDE SALAD' }] }),
    )
    expect(conflict.rows[0].conflicts.map((c) => c.code)).toEqual(['INVENTORY_NAME_EXISTS'])
  })

  it('flags duplicate edited names across rows', () => {
    const plan = planProductImports(
      [
        row({ inventoryCode: 'A', localName: 'Same Name', target: 'RETAIL', categoryId: 'cat-beer' }),
        row({ inventoryCode: 'B', localName: ' same  name ', target: 'RECIPE' }),
      ],
      ctx(),
    )
    expect(plan.rows[0].conflicts.map((c) => c.code)).toContain('NAME_REPEATED')
    expect(plan.rows[1].conflicts.map((c) => c.code)).toContain('NAME_REPEATED')
    expect(plan.canApply).toBe(false)
  })

  it('treats an empty batch as not applicable', () => {
    const plan = planProductImports([], ctx())
    expect(plan.rows).toEqual([])
    expect(plan.counts.total).toBe(0)
    expect(plan.canApply).toBe(false)
  })
})

describe('planProductImports — code conflicts', () => {
  it('flags CODE_TAKEN case-insensitively with the current holder and shared message', () => {
    const plan = planProductImports(
      [row({ inventoryCode: 'tap asahi', target: 'RECIPE' })],
      ctx({ menuItems: [{ id: 'm2', name: 'OTHER ASAHI', swiftPosId: 'TAP ASAHI' }] }),
    )
    expect(plan.rows[0].status).toBe('CONFLICT')
    expect(plan.rows[0].conflicts[0]).toMatchObject({
      code: 'CODE_TAKEN',
      holder: { id: 'm2', name: 'OTHER ASAHI' },
      message: 'OTHER ASAHI IS ALREADY LINKED TO SWIFTPOS CODE tap asahi',
    })
    expect(plan.conflicts[0]).toMatchObject({
      index: 0,
      inventoryCode: 'tap asahi',
      code: 'CODE_TAKEN',
    })
    expect(plan.canApply).toBe(false)
  })

  it('flags CODE_REPEATED for duplicate codes and BLANK_CODE for an empty code', () => {
    const repeated = planProductImports(
      [
        row({ inventoryCode: 'DUP', target: 'RECIPE' }),
        row({ inventoryCode: ' dup ', description: 'Other', target: 'RECIPE' }),
      ],
      ctx(),
    )
    expect(repeated.rows.map((r) => r.conflicts.map((c) => c.code))).toEqual([
      ['CODE_REPEATED'],
      ['CODE_REPEATED'],
    ])
    expect(repeated.canApply).toBe(false)

    const blank = planProductImports(
      [row({ inventoryCode: '   ', description: 'Something', target: 'RECIPE' })],
      ctx(),
    )
    expect(blank.rows[0].conflicts.map((c) => c.code)).toContain('BLANK_CODE')
    expect(blank.canApply).toBe(false)
  })

  it('flags NAME_REPEATED when two selected rows produce the same local name', () => {
    const plan = planProductImports(
      [
        row({ inventoryCode: 'A', description: 'Side  Salad', target: 'RECIPE' }),
        row({ inventoryCode: 'B', description: 'side salad', target: 'STOCK', categoryId: 'cat-beer' }),
      ],
      ctx(),
    )
    expect(plan.rows[0].conflicts.map((c) => c.code)).toContain('NAME_REPEATED')
    expect(plan.rows[1].conflicts.map((c) => c.code)).toContain('NAME_REPEATED')
    expect(plan.canApply).toBe(false)
  })
})

describe('planProductImports — same-name conflicts', () => {
  it('flags RECIPE_NAME_EXISTS for a recipe target (case/whitespace-insensitive)', () => {
    const plan = planProductImports(
      [row({ inventoryCode: 'NEW', description: 'side   salad', target: 'RECIPE' })],
      ctx({ recipes: [{ id: 'r1', name: 'SIDE SALAD' }] }),
    )
    expect(plan.rows[0].conflicts).toEqual([
      {
        code: 'RECIPE_NAME_EXISTS',
        message: 'A RECIPE WITH THIS NAME ALREADY EXISTS',
        holder: { id: 'r1', name: 'SIDE SALAD' },
      },
    ])
    expect(plan.canApply).toBe(false)
  })

  it('flags INVENTORY_NAME_EXISTS for a stock target and ignores the other target', () => {
    const stock = planProductImports(
      [
        row({
          inventoryCode: 'NEW',
          description: 'SIDE SALAD',
          target: 'STOCK',
          categoryId: 'cat-beer',
        }),
      ],
      ctx({ inventoryItems: [{ id: 'i1', name: 'side salad' }] }),
    )
    expect(stock.rows[0].conflicts.map((c) => c.code)).toEqual(['INVENTORY_NAME_EXISTS'])

    const recipe = planProductImports(
      [row({ inventoryCode: 'NEW', description: 'SIDE SALAD', target: 'RECIPE' })],
      ctx({ inventoryItems: [{ id: 'i1', name: 'side salad' }] }),
    )
    expect(recipe.rows[0].status).toBe('READY')

    const stockWithRecipe = planProductImports(
      [
        row({
          inventoryCode: 'NEW',
          description: 'SIDE SALAD',
          target: 'STOCK',
          categoryId: 'cat-beer',
        }),
      ],
      ctx({ recipes: [{ id: 'r1', name: 'SIDE SALAD' }] }),
    )
    expect(stockWithRecipe.rows[0].status).toBe('READY')
  })

  it('flags MENU_ITEM_NAME_EXISTS with a link-instead hint for both targets', () => {
    const plan = planProductImports(
      [
        row({ inventoryCode: 'NEW', description: 'HEINEKEN', target: 'RECIPE' }),
        row({
          inventoryCode: 'NEW2',
          description: 'Heineken',
          target: 'STOCK',
          categoryId: 'cat-beer',
        }),
      ],
      ctx({ menuItems: [{ id: 'm1', name: 'HEINEKEN', swiftPosId: null }] }),
    )
    for (const r of plan.rows) {
      const conflict = r.conflicts.find((c) => c.code === 'MENU_ITEM_NAME_EXISTS')
      expect(conflict).toMatchObject({
        message: 'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD',
        holder: { id: 'm1', name: 'HEINEKEN' },
      })
    }
    expect(plan.canApply).toBe(false)
  })
})

describe('planProductImports — categories & warnings', () => {
  it('requires a category for stock rows and rejects unknown/inactive ones', () => {
    const required = planProductImports(
      [row({ inventoryCode: 'A', target: 'STOCK' })],
      ctx(),
    )
    expect(required.rows[0].conflicts.map((c) => c.code)).toEqual(['CATEGORY_REQUIRED'])

    const unknown = planProductImports(
      [row({ inventoryCode: 'A', target: 'STOCK', categoryId: 'nope' })],
      ctx(),
    )
    expect(unknown.rows[0].conflicts.map((c) => c.code)).toEqual(['UNKNOWN_CATEGORY'])

    const inactive = planProductImports(
      [row({ inventoryCode: 'A', target: 'STOCK', categoryId: 'cat-off' })],
      ctx({
        categories: [
          { id: 'cat-beer', name: 'BEER', isActive: true },
          { id: 'cat-off', name: 'OLD', isActive: false },
        ],
      }),
    )
    expect(inactive.rows[0].conflicts.map((c) => c.code)).toEqual(['UNKNOWN_CATEGORY'])
  })

  it('requires a valid category for RETAIL rows and flags its name conflicts', () => {
    const required = planProductImports(
      [row({ inventoryCode: 'BAIT', target: 'RETAIL' })],
      ctx(),
    )
    expect(required.rows[0].conflicts.map((c) => c.code)).toEqual(['CATEGORY_REQUIRED'])

    const unknown = planProductImports(
      [row({ inventoryCode: 'BAIT', target: 'RETAIL', categoryId: 'nope' })],
      ctx(),
    )
    expect(unknown.rows[0].conflicts.map((c) => c.code)).toEqual(['UNKNOWN_CATEGORY'])

    const menuName = planProductImports(
      [row({ inventoryCode: 'BAIT', description: 'Bait', target: 'RETAIL', categoryId: 'cat-beer' })],
      ctx({ menuItems: [{ id: 'm1', name: 'BAIT', swiftPosId: null }] }),
    )
    expect(menuName.rows[0].conflicts.map((c) => c.code)).toContain('MENU_ITEM_NAME_EXISTS')
    expect(menuName.canApply).toBe(false)
  })

  it('ignores categoryId for recipe rows', () => {
    const plan = planProductImports(
      [row({ inventoryCode: 'A', target: 'RECIPE', categoryId: 'nope' })],
      ctx(),
    )
    expect(plan.rows[0].status).toBe('READY')
    expect(plan.rows[0].categoryId).toBeNull()
  })

  it('warns on discontinued and inactive products without blocking them', () => {
    const plan = planProductImports(
      [
        row({
          inventoryCode: 'OLD',
          target: 'RECIPE',
          discontinued: true,
          active: false,
        }),
        row({ inventoryCode: 'MISSING_FLAG', target: 'RECIPE', active: undefined }),
      ],
      ctx(),
    )
    expect(plan.rows[0].warnings).toEqual(['DISCONTINUED', 'INACTIVE'])
    expect(plan.rows[0].status).toBe('READY')
    expect(plan.rows[0].conflicts).toEqual([])
    expect(plan.rows[1].warnings).toEqual([])
    expect(plan.canApply).toBe(true)
  })
})

describe('suggestInventoryCategoryId', () => {
  const categories = [
    { id: 'c-beer', name: 'BEER', isActive: true },
    { id: 'c-wine', name: 'WINE', isActive: true },
    { id: 'c-off', name: 'OFF', isActive: false },
  ]

  it('matches category / master group / print group case-insensitively', () => {
    expect(
      suggestInventoryCategoryId([{ category: ' beer ', masterGroupName: 'X', printGroupName: 'Y' }], categories),
    ).toBe('c-beer')
    expect(
      suggestInventoryCategoryId([{ category: '', masterGroupName: 'wine', printGroupName: '' }], categories),
    ).toBe('c-wine')
    expect(
      suggestInventoryCategoryId([{ category: '', masterGroupName: '', printGroupName: 'Beer' }], categories),
    ).toBe('c-beer')
  })

  it('picks the most common match, breaks ties deterministically and ignores inactive categories', () => {
    expect(
      suggestInventoryCategoryId(
        [
          { category: 'BEER' },
          { category: 'WINE' },
          { category: 'WINE' },
        ],
        categories,
      ),
    ).toBe('c-wine')
    expect(
      suggestInventoryCategoryId([{ category: 'WINE' }, { category: 'BEER' }], categories),
    ).toBe('c-beer')
    expect(suggestInventoryCategoryId([{ category: 'OFF' }], categories)).toBeNull()
  })

  it('returns null when nothing matches', () => {
    expect(suggestInventoryCategoryId([{ category: 'SNACKS' }], categories)).toBeNull()
    expect(suggestInventoryCategoryId([], categories)).toBeNull()
  })
})
