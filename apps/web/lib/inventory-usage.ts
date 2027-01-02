// Delete protection for inventory items that are still referenced elsewhere.
//
// Pure helpers only (no Prisma). The DB half lives in inventory-usage.server.ts
// so a client bundle can import these types/labels safely.
import { SUPPLIERS_HREF } from './hub-tabs'

export const INVENTORY_IN_USE_ERROR = 'IN USE'

export type InventoryBlockerKind =
  | 'FLOOR_PLAN_ELEMENT'
  | 'FLOOR_PLAN_SETUP'
  | 'STOCKTAKE'
  | 'RECIPE'
  | 'RECIPE_STOCK'
  | 'TASK'
  | 'PRODUCT_LINK'
  | 'SERVE'
  | 'MENU_OPTION'
  | 'MENU_LINE'
  | 'SUPPLIER_CODE'
  | 'PURCHASE_ORDER'
  | 'INVOICE'
  | 'DELIVERY'
  | 'FURNITURE_BOM'
  | 'SUPPLIER_ALIAS'
  | 'PRICE_MOVEMENT'
  | 'COLLECTION_PICKUP'

export interface InventoryBlocker {
  kind: InventoryBlockerKind
  count: number
  /** Plain-English, e.g. "Used in 3 recipes". */
  label: string
  /** The page that owns the reference, so the user can go and remove it. */
  href: string
}

/** Where each kind of reference is managed in the admin app. */
export const INVENTORY_BLOCKER_HREF: Record<InventoryBlockerKind, string> = {
  FLOOR_PLAN_ELEMENT: '/admin/events?tab=rooms',
  FLOOR_PLAN_SETUP: '/admin/events?tab=rooms',
  STOCKTAKE: '/admin/ops?tab=inventory&sub=stocktake',
  RECIPE: '/admin/ops?tab=inventory&sub=recipes',
  RECIPE_STOCK: '/admin/ops?tab=inventory&sub=recipes',
  TASK: '/admin/execution?tab=tasks',
  PRODUCT_LINK: '/admin/ops?tab=inventory&sub=menu-items',
  SERVE: '/admin/ops?tab=inventory&sub=menu-items',
  MENU_OPTION: '/admin/ops?tab=inventory&sub=menu-items',
  MENU_LINE: '/admin/ops?tab=menu&sub=menus',
  SUPPLIER_CODE: SUPPLIERS_HREF,
  PURCHASE_ORDER: '/admin/ops?tab=inventory&sub=purchasing',
  INVOICE: '/admin/ops?tab=inventory&sub=invoices',
  DELIVERY: '/admin/compliance?tab=deliveries',
  FURNITURE_BOM: '/admin/ops?tab=inventory',
  SUPPLIER_ALIAS: SUPPLIERS_HREF,
  PRICE_MOVEMENT: '/admin/ops?tab=inventory&sub=invoices',
  COLLECTION_PICKUP: '/admin/ops?tab=inventory',
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** Plain-English description of one blocker row. */
export function describeInventoryBlocker(kind: InventoryBlockerKind, count: number): string {
  const n = Math.max(0, Math.floor(count))
  switch (kind) {
    case 'FLOOR_PLAN_ELEMENT':
      return `Used on ${plural(n, 'a floor plan element', `${n} floor plan elements`)}`
    case 'FLOOR_PLAN_SETUP':
      return `Placed in ${plural(n, 'a floor plan setup', `${n} floor plan setups`)}`
    case 'STOCKTAKE':
      return `Counted in ${plural(n, 'a stocktake', `${n} stocktakes`)}`
    case 'RECIPE':
      return `Used in ${plural(n, 'a recipe', `${n} recipes`)}`
    case 'RECIPE_STOCK':
      return `Backs ${plural(n, 'a stocked recipe', `${n} stocked recipes`)}`
    case 'TASK':
      return `Linked to ${plural(n, 'a task', `${n} tasks`)}`
    case 'PRODUCT_LINK':
      return `Linked to ${plural(n, 'a menu product', `${n} menu products`)}`
    case 'SERVE':
      return `Used as a serve on ${plural(n, 'a menu product', `${n} menu products`)}`
    case 'MENU_OPTION':
      return `Used as a product option on ${plural(n, 'a menu product', `${n} menu products`)}`
    case 'MENU_LINE':
      return `Listed on ${plural(n, 'a menu', `${n} menus`)}`
    case 'SUPPLIER_CODE':
      return `Has ${plural(n, 'a supplier code', `${n} supplier codes`)}`
    case 'PURCHASE_ORDER':
      return `On ${plural(n, 'a purchase order', `${n} purchase orders`)}`
    case 'INVOICE':
      return `On ${plural(n, 'a supplier invoice', `${n} supplier invoices`)}`
    case 'DELIVERY':
      return `On ${plural(n, 'a delivery record', `${n} delivery records`)}`
    case 'FURNITURE_BOM':
      return `Used on ${plural(n, "a furniture bill of materials", `${n} furniture bills of materials`)}`
    case 'SUPPLIER_ALIAS':
      return `Remembered as ${plural(n, 'a supplier item name', `${n} supplier item names`)}`
    case 'PRICE_MOVEMENT':
      return `Has ${plural(n, 'a price history entry', `${n} price history entries`)}`
    case 'COLLECTION_PICKUP':
      return `On ${plural(n, 'a collection pickup', `${n} collection pickups`)}`
    default:
      return 'Still in use'
  }
}

/** Fixed, human-friendly order for the blocker list. */
export const INVENTORY_BLOCKER_ORDER: InventoryBlockerKind[] = [
  'FLOOR_PLAN_ELEMENT',
  'FLOOR_PLAN_SETUP',
  'STOCKTAKE',
  'RECIPE',
  'RECIPE_STOCK',
  'TASK',
  'PRODUCT_LINK',
  'SERVE',
  'MENU_OPTION',
  'MENU_LINE',
  'SUPPLIER_CODE',
  'PURCHASE_ORDER',
  'INVOICE',
  'DELIVERY',
  'FURNITURE_BOM',
  'SUPPLIER_ALIAS',
  'PRICE_MOVEMENT',
  'COLLECTION_PICKUP',
]

/**
 * Blocker kinds that genuinely prevent UNSTOCKING a recipe's backing item
 * (#666 Phase 2a). Historical / append-only rows — stocktakes (which
 * auto-include every live item), purchasing / invoices / deliveries, price
 * history, supplier aliases, collection pickups and task links — and the
 * recipe's own `RECIPE_STOCK` link are NOT here: they must never lock a made
 * stock item out of being unstocked. Only active authoring / structural
 * references block.
 */
export const UNSTOCK_BLOCKING_KINDS: readonly InventoryBlockerKind[] = [
  'FLOOR_PLAN_ELEMENT',
  'FLOOR_PLAN_SETUP',
  'RECIPE',
  'PRODUCT_LINK',
  'SERVE',
  'MENU_OPTION',
  'MENU_LINE',
  'SUPPLIER_CODE',
  'FURNITURE_BOM',
]

/** Narrow a full blocker list to the ones that still block UNSTOCK. */
export function unstockBlockers(blockers: readonly InventoryBlocker[]): InventoryBlocker[] {
  const allowed = new Set<InventoryBlockerKind>(UNSTOCK_BLOCKING_KINDS)
  return blockers.filter((b) => allowed.has(b.kind))
}

/** Stable, deterministic ordering for a list of blockers. */
export function sortInventoryBlockers(blockers: InventoryBlocker[]): InventoryBlocker[] {
  const rank = new Map(INVENTORY_BLOCKER_ORDER.map((kind, i) => [kind, i]))
  return [...blockers].sort((a, b) => (rank.get(a.kind) ?? 999) - (rank.get(b.kind) ?? 999))
}

/** Summary sentence shown above the blocker list. */
export function summariseInventoryBlockers(blockers: InventoryBlocker[]): string {
  const total = blockers.reduce((sum, b) => sum + b.count, 0)
  if (total === 0) return ''
  return `This item is still in use (${total} ${total === 1 ? 'link' : 'links'}). Remove it from the places below, or cancel.`
}

// --- Where-used detail (#703) -------------------------------------------------
// Client-safe shapes for the worker product detail / where-used summary. The
// DB half lives in inventory-usage.server.ts.

export interface InventoryUsageRecipe {
  id: string
  name: string
}

export interface InventoryUsageProduct {
  id: string
  name: string
  howToServe: string | null
}

export interface InventoryUsageServe {
  id: string
  menuItemId: string
  menuItemName: string
  label: string | null
  method: string
  howToServe: string | null
  recipeId: string | null
  recipeName: string | null
}

export interface InventoryUsageMenu {
  id: string
  name: string
}

export interface InventoryUsageSummary {
  recipeCount: number
  productCount: number
  serveCount: number
  menuCount: number
}

export interface InventoryUsageDetail {
  recipes: InventoryUsageRecipe[]
  products: InventoryUsageProduct[]
  serves: InventoryUsageServe[]
  menus: InventoryUsageMenu[]
  summary: InventoryUsageSummary
}

/** Plain-English where-used summary for the product detail screen. */
export function summariseInventoryUsage(detail: Pick<InventoryUsageDetail, 'summary'>): string {
  const { recipeCount, productCount, serveCount, menuCount } = detail.summary
  const parts: string[] = []
  if (recipeCount > 0) parts.push(`${recipeCount} ${recipeCount === 1 ? 'recipe' : 'recipes'}`)
  if (productCount > 0) {
    parts.push(`${productCount} ${productCount === 1 ? 'menu product' : 'menu products'}`)
  }
  if (serveCount > 0) parts.push(`${serveCount} ${serveCount === 1 ? 'serve' : 'serves'}`)
  if (menuCount > 0) parts.push(`${menuCount} ${menuCount === 1 ? 'menu' : 'menus'}`)
  if (parts.length === 0) return 'Not used in any recipes, menu products or menus yet.'
  return `Used in ${parts.join(', ')}.`
}
