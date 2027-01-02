import { describe, it, expect } from 'vitest'
import {
  describeInventoryBlocker,
  sortInventoryBlockers,
  summariseInventoryBlockers,
  summariseInventoryUsage,
  unstockBlockers,
  INVENTORY_BLOCKER_HREF,
  INVENTORY_IN_USE_ERROR,
  type InventoryBlocker,
  type InventoryBlockerKind,
  type InventoryUsageDetail,
} from './inventory-usage'

describe('inventory-usage', () => {
  it('describes singular and plural blockers in plain English', () => {
    expect(describeInventoryBlocker('RECIPE', 1)).toBe('Used in a recipe')
    expect(describeInventoryBlocker('RECIPE', 3)).toBe('Used in 3 recipes')
    expect(describeInventoryBlocker('RECIPE_STOCK', 1)).toBe('Backs a stocked recipe')
    expect(describeInventoryBlocker('RECIPE_STOCK', 2)).toBe('Backs 2 stocked recipes')
    expect(describeInventoryBlocker('FLOOR_PLAN_ELEMENT', 1)).toBe('Used on a floor plan element')
    expect(describeInventoryBlocker('STOCKTAKE', 2)).toBe('Counted in 2 stocktakes')
    expect(describeInventoryBlocker('TASK', 1)).toBe('Linked to a task')
    expect(describeInventoryBlocker('MENU_OPTION', 1)).toBe('Used as a product option on a menu product')
    expect(describeInventoryBlocker('MENU_OPTION', 2)).toBe('Used as a product option on 2 menu products')
    expect(describeInventoryBlocker('FURNITURE_BOM', 2)).toBe('Used on 2 furniture bills of materials')
  })

  it('exposes a stable error code and a management page for every kind', () => {
    expect(INVENTORY_IN_USE_ERROR).toBe('IN USE')
    expect(INVENTORY_BLOCKER_HREF.RECIPE).toBe('/admin/ops?tab=inventory&sub=recipes')
    expect(INVENTORY_BLOCKER_HREF.RECIPE_STOCK).toBe('/admin/ops?tab=inventory&sub=recipes')
    expect(INVENTORY_BLOCKER_HREF.STOCKTAKE).toBe('/admin/ops?tab=inventory&sub=stocktake')
    expect(INVENTORY_BLOCKER_HREF.FLOOR_PLAN_ELEMENT).toBe('/admin/events?tab=rooms')
    expect(INVENTORY_BLOCKER_HREF.MENU_OPTION).toBe('/admin/ops?tab=inventory&sub=menu-items')
    expect(INVENTORY_BLOCKER_HREF.SUPPLIER_CODE).toBe('/admin/ops?tab=inventory&sub=suppliers')
    expect(INVENTORY_BLOCKER_HREF.SUPPLIER_ALIAS).toBe('/admin/ops?tab=inventory&sub=suppliers')
  })

  it('sorts blockers into the fixed human order', () => {
    const blockers: InventoryBlocker[] = [
      { kind: 'PRICE_MOVEMENT', count: 1, label: 'Has a price history entry', href: '#' },
      { kind: 'FLOOR_PLAN_ELEMENT', count: 1, label: 'Used on a floor plan element', href: '#' },
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '#' },
    ]
    expect(sortInventoryBlockers(blockers).map((b) => b.kind)).toEqual([
      'FLOOR_PLAN_ELEMENT',
      'RECIPE',
      'PRICE_MOVEMENT',
    ])
  })

  it('summarises the where-used detail for the worker product screen (#703)', () => {
    const base: InventoryUsageDetail = {
      recipes: [],
      products: [],
      serves: [],
      menus: [],
      summary: { recipeCount: 0, productCount: 0, serveCount: 0, menuCount: 0 },
    }
    expect(summariseInventoryUsage(base)).toBe(
      'Not used in any recipes, menu products or menus yet.',
    )
    expect(
      summariseInventoryUsage({
        summary: { recipeCount: 1, productCount: 0, serveCount: 0, menuCount: 0 },
      }),
    ).toBe('Used in 1 recipe.')
    expect(
      summariseInventoryUsage({
        summary: { recipeCount: 2, productCount: 1, serveCount: 1, menuCount: 3 },
      }),
    ).toBe('Used in 2 recipes, 1 menu product, 1 serve, 3 menus.')
  })

  it('summarises the total number of links', () => {
    expect(summariseInventoryBlockers([])).toBe('')
    const blockers: InventoryBlocker[] = [
      { kind: 'RECIPE', count: 2, label: 'Used in 2 recipes', href: '#' },
      { kind: 'TASK', count: 1, label: 'Linked to a task', href: '#' },
    ]
    expect(summariseInventoryBlockers(blockers)).toBe(
      'This item is still in use (3 links). Remove it from the places below, or cancel.',
    )
  })

  it('unstockBlockers ignores historical/append-only rows including stocktakes', () => {
    const blocker = (kind: InventoryBlockerKind, count = 1): InventoryBlocker => ({
      kind,
      count,
      label: describeInventoryBlocker(kind, count),
      href: '#',
    })
    const historical: InventoryBlockerKind[] = [
      'STOCKTAKE',
      'PURCHASE_ORDER',
      'INVOICE',
      'DELIVERY',
      'PRICE_MOVEMENT',
      'SUPPLIER_ALIAS',
      'COLLECTION_PICKUP',
      'TASK',
      'RECIPE_STOCK',
    ]
    expect(unstockBlockers(historical.map((k) => blocker(k)))).toEqual([])
  })

  it('unstockBlockers keeps live authoring/structural references', () => {
    const blocker = (kind: InventoryBlockerKind): InventoryBlocker => ({
      kind,
      count: 1,
      label: describeInventoryBlocker(kind, 1),
      href: '#',
    })
    const active: InventoryBlockerKind[] = [
      'RECIPE',
      'SERVE',
      'MENU_OPTION',
      'MENU_LINE',
      'PRODUCT_LINK',
    ]
    expect(unstockBlockers(active.map(blocker)).map((b) => b.kind)).toEqual(active)
  })
})
