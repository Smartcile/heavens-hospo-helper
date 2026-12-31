import { describe, it, expect } from 'vitest'
import {
  UNCATEGORISED,
  buildProductLinks,
  groupProductsByCategory,
  linkedMenuItemLabel,
  parseProducts,
  type MenuItemRef,
  type SwiftPosProduct,
} from '@/lib/swiftpos-products'

function product(over: Partial<SwiftPosProduct> & { inventoryCode: string }): SwiftPosProduct {
  return {
    description: over.inventoryCode,
    category: 'BEER',
    categoryNumber: null,
    printGroupNumber: null,
    printGroupName: '',
    masterGroupName: '',
    active: true,
    discontinued: false,
    price: 0,
    ...over,
  }
}

describe('parseProducts', () => {
  it('reads the page envelope (camelCase) with hasMore + total', () => {
    const page = parseProducts({
      page: 1,
      pageSize: 100,
      total: 250,
      hasMore: true,
      rows: [
        { inventoryCode: 'TAP ASAHI', description: 'Asahi', category: 'BEER', printGroupName: 'BAR', masterGroupName: 'BEV', price: 12.5 },
      ],
    })
    expect(page.hasMore).toBe(true)
    expect(page.total).toBe(250)
    expect(page.rows[0]).toEqual({
      inventoryCode: 'TAP ASAHI',
      description: 'Asahi',
      category: 'BEER',
      categoryNumber: null,
      printGroupNumber: null,
      printGroupName: 'BAR',
      masterGroup: '',
      masterGroupName: 'BEV',
      active: false,
      discontinued: false,
      price: 12.5,
    })
  })

  it('reads the numeric printGroup + stockCategory category number (#630)', () => {
    const page = parseProducts({
      rows: [
        {
          inventoryCode: 'PIZZA-MARG',
          description: 'Margherita',
          category: 'Pizzas',
          stockCategory: 12,
          printGroup: 4,
          printGroupName: 'Pizzas',
        },
        {
          InventoryCode: 'COFFEE',
          Category: 'Hot Drinks',
          StockCategory: '7',
          PrintGroup: '2',
          PrintGroupName: 'Bar',
        },
      ],
    })
    expect(page.rows[0]).toMatchObject({
      categoryNumber: 12,
      printGroupNumber: 4,
      category: 'Pizzas',
      printGroupName: 'Pizzas',
    })
    expect(page.rows[1]).toMatchObject({
      categoryNumber: 7,
      printGroupNumber: 2,
    })
  })

  it('reads the numeric masterGroup id alongside masterGroupName (camel/Pascal, #482)', () => {
    const page = parseProducts({
      rows: [
        { inventoryCode: 'FOOD 1', masterGroup: 12, masterGroupName: 'Food' },
        { inventoryCode: 'FOOD 2', MasterGroup: '7', MasterGroupName: 'Coffee' },
      ],
    })
    expect(page.rows[0]).toMatchObject({ masterGroup: '12', masterGroupName: 'Food' })
    expect(page.rows[1]).toMatchObject({ masterGroup: '7', masterGroupName: 'Coffee' })
  })

  it('reads PascalCase rows and coerces short flags/price strings', () => {
    const page = parseProducts({
      Rows: [{ InventoryCode: 'X', Description: 'X', Category: '', Active: 1, Discontinued: 0, Price: '9.9' }],
      HasMore: false,
      Total: 1,
    })
    expect(page.rows[0]).toMatchObject({ inventoryCode: 'X', active: true, discontinued: false, price: 9.9 })
  })

  it('tolerates a bare array and drops malformed / duplicate codes', () => {
    const page = parseProducts([
      { inventoryCode: 'A' },
      { inventoryCode: 'a' },
      { description: 'no code' },
      null,
    ])
    expect(page.rows.map((r) => r.inventoryCode)).toEqual(['A'])
    expect(page.hasMore).toBe(false)
    expect(page.total).toBe(1)
    expect(parseProducts(null)).toEqual({ rows: [], hasMore: false, total: 0 })
  })
})

describe('buildProductLinks', () => {
  const products = [
    product({ inventoryCode: 'TAP ASAHI', description: 'Asahi' }),
    product({ inventoryCode: 'BTL HEINEKEN', description: 'Heineken' }),
    product({ inventoryCode: 'UNMAPPED', description: 'Nothing local' }),
    product({ inventoryCode: 'DUP', description: 'Duplicated code' }),
  ]

  const menuItems: MenuItemRef[] = [
    { id: 'm1', name: 'ASAHI TAP', swiftPosId: 'tap asahi' },
    { id: 'm2', name: 'HEINEKEN', swiftPosId: null },
    { id: 'm3', name: 'GONE', swiftPosId: 'DELETED POS ITEM' },
    { id: 'm4', name: 'DUP ONE', swiftPosId: 'DUP' },
    { id: 'm5', name: 'DUP TWO', swiftPosId: 'dup' },
  ]

  it('classifies linked / unlinked rows case-insensitively', () => {
    const report = buildProductLinks(products, menuItems)
    expect(report.rows.find((r) => r.inventoryCode === 'TAP ASAHI')?.linked).toEqual([{ id: 'm1', name: 'ASAHI TAP' }])
    expect(report.rows.find((r) => r.inventoryCode === 'BTL HEINEKEN')?.linked).toEqual([])
    expect(report.linkedCount).toBe(2) // TAP ASAHI + DUP
    expect(report.unlinkedCount).toBe(2) // BTL HEINEKEN + UNMAPPED
  })

  it('surfaces duplicate codes instead of letting one win', () => {
    const report = buildProductLinks(products, menuItems)
    expect(report.duplicates).toEqual([{ code: 'DUP', items: [{ id: 'm4', name: 'DUP ONE' }, { id: 'm5', name: 'DUP TWO' }] }])
    expect(report.rows.find((r) => r.inventoryCode === 'DUP')?.linked).toHaveLength(2)
  })

  it('lists local codes missing from the SwiftPOS master as orphans', () => {
    const report = buildProductLinks(products, menuItems)
    expect(report.orphans).toEqual([{ code: 'DELETED POS ITEM', items: [{ id: 'm3', name: 'GONE' }] }])
    expect(report.orphansSuppressed).toBe(false)
  })

  it('hides orphans when the product catalogue is truncated', () => {
    const report = buildProductLinks(products, menuItems, { truncated: true })
    expect(report.orphans).toEqual([])
    expect(report.orphansSuppressed).toBe(true)
    // Duplicates come from the local list, so they stay reliable.
    expect(report.duplicates).toHaveLength(1)
  })

  it('links and reports serve codes alongside product codes (#666)', () => {
    const serveProducts = [
      product({ inventoryCode: 'WINE GLASS', description: 'Fickle glass' }),
      product({ inventoryCode: 'DUP', description: 'Dup product' }),
    ]
    const serveMenuItems: MenuItemRef[] = [
      {
        id: 'w1',
        name: 'FICKLE MISTRESS',
        swiftPosId: null,
        serves: [
          { id: 's-glass', label: 'GLASS', swiftPosId: 'WINE GLASS' },
          { id: 's-old', label: 'CARAFE', swiftPosId: 'OLD SERVE' },
          { id: 's-dup', label: 'BOTTLE', swiftPosId: 'DUP' },
        ],
      },
      { id: 'm2', name: 'DUP PRODUCT', swiftPosId: 'dup' },
    ]
    const report = buildProductLinks(serveProducts, serveMenuItems)

    expect(report.rows.find((r) => r.inventoryCode === 'WINE GLASS')?.linked).toEqual([
      { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-glass', serveLabel: 'GLASS' },
    ])
    expect(report.linkedCount).toBe(2)
    expect(report.unlinkedCount).toBe(0)
    expect(report.orphans).toEqual([
      {
        code: 'OLD SERVE',
        items: [
          { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-old', serveLabel: 'CARAFE' },
        ],
      },
    ])
    expect(report.duplicates).toEqual([
      {
        code: 'DUP',
        items: [
          { id: 'w1', name: 'FICKLE MISTRESS', serveId: 's-dup', serveLabel: 'BOTTLE' },
          { id: 'm2', name: 'DUP PRODUCT' },
        ],
      },
    ])
  })

  it('labels linked product and serve entries for display', () => {
    expect(linkedMenuItemLabel({ id: 'm1', name: 'ASAHI' })).toBe('ASAHI')
    expect(
      linkedMenuItemLabel({
        id: 'w1',
        name: 'FICKLE MISTRESS',
        serveId: 's1',
        serveLabel: 'GLASS',
      }),
    ).toBe('FICKLE MISTRESS — GLASS')
    expect(
      linkedMenuItemLabel({ id: 'w1', name: 'FICKLE MISTRESS', serveId: 's1', serveLabel: null }),
    ).toBe('FICKLE MISTRESS — SERVE')
  })
})

describe('groupProductsByCategory', () => {
  it('groups alphabetically, sorts rows, and pins UNCATEGORISED last', () => {
    const rows = buildProductLinks(
      [
        product({ inventoryCode: 'Z', description: 'Zebra', category: '' }),
        product({ inventoryCode: 'B', description: 'Beta', category: 'WINE' }),
        product({ inventoryCode: 'A', description: 'Alpha', category: 'BEER' }),
        product({ inventoryCode: 'C', description: 'Charlie', category: 'BEER' }),
      ],
      [],
    ).rows

    const groups = groupProductsByCategory(rows)
    expect(groups.map((g) => g.category)).toEqual(['BEER', 'WINE', UNCATEGORISED])
    expect(groups[0].rows.map((r) => r.description)).toEqual(['Alpha', 'Charlie'])
  })
})
