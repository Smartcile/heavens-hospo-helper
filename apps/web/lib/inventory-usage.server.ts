// DB half of inventory delete protection. Every relation on InventoryItem is
// counted here, so a soft delete (and the permanent-purge path) refuses to
// break a floor plan, stocktake, recipe or purchase record.
//
// Default mode ignores soft-deleted parents/rows — they are no longer "in use".
// `includeDeletedParents` (used for `?permanent=1`) counts every PHYSICAL row
// instead: a soft-deleted supplier code / alias / price movement / delivery or
// stocktake line still carries a required FK, so a hard delete would throw
// P2003 even though it was hidden from the soft-delete check.

import { prisma } from '@hospo-ops/db'
import {
  describeInventoryBlocker,
  INVENTORY_BLOCKER_HREF,
  sortInventoryBlockers,
  type InventoryBlocker,
  type InventoryBlockerKind,
  type InventoryUsageDetail,
  type InventoryUsageMenu,
  type InventoryUsageProduct,
  type InventoryUsageRecipe,
  type InventoryUsageServe,
} from './inventory-usage'

export interface FindInventoryBlockersOptions {
  /**
   * Permanent purge: count physical rows regardless of soft-deleted parents
   * or child rows. Returns the same 409 blocker list.
   */
  includeDeletedParents?: boolean
}

export async function findInventoryBlockers(
  itemId: string,
  options: FindInventoryBlockersOptions = {},
): Promise<InventoryBlocker[]> {
  const live = !options.includeDeletedParents

  const counts = await Promise.all([
    // Floor plans: base-plan elements and placed furniture in a setup.
    prisma.elementInventoryItem.count({
      where: { itemId, ...(live ? { element: { deletedAt: null } } : {}) },
    }),
    prisma.setupItem.count({
      where: {
        furnitureItemId: itemId,
        ...(live ? { deletedAt: null, setup: { deletedAt: null } } : {}),
      },
    }),
    // Stocktake counts.
    prisma.stocktakeLineItem.count({
      where: { itemId, ...(live ? { record: { deletedAt: null } } : {}) },
    }),
    // Recipe ingredients / sub-recipes.
    prisma.recipeLineItem.count({
      where: { inventoryItemId: itemId, ...(live ? { recipe: { deletedAt: null } } : {}) },
    }),
    // Stocked recipes (#666 Phase 2a): `Recipe.stockItemId @unique` backing
    // item. A permanent purge counts soft-deleted recipes too — the FK still
    // exists and a hard delete would throw P2003 (revive-or-unlink first).
    prisma.recipe.count({
      where: { stockItemId: itemId, ...(live ? { deletedAt: null } : {}) },
    }),
    // Task item links (H&S readings and everyday tasks).
    prisma.task.count({
      where: { linkedItemId: itemId, ...(live ? { deletedAt: null } : {}) },
    }),
    // Product equipment / stock links and POS serves.
    prisma.menuItemInventoryItem.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { deletedAt: null, menuItem: { deletedAt: null } } : {}),
      },
    }),
    prisma.menuItemServe.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { deletedAt: null, menuItem: { deletedAt: null } } : {}),
      },
    }),
    // Product option drawdown (a choice can be mapped to a stock item).
    prisma.menuItemOptionChoice.count({
      where: {
        inventoryItemId: itemId,
        ...(live
          ? { deletedAt: null, group: { deletedAt: null, menuItem: { deletedAt: null } } }
          : {}),
      },
    }),
    // Stock lines on a menu.
    prisma.menuMenuItem.count({
      where: { inventoryItemId: itemId, ...(live ? { menu: { deletedAt: null } } : {}) },
    }),
    // Supplier SKU / recognition memory.
    prisma.supplierItemCode.count({
      where: { inventoryItemId: itemId, ...(live ? { deletedAt: null } : {}) },
    }),
    // Purchasing / receiving / invoicing history.
    prisma.purchaseOrderLine.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { deletedAt: null, purchaseOrder: { deletedAt: null } } : {}),
      },
    }),
    prisma.supplierInvoiceLine.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { deletedAt: null, invoice: { deletedAt: null } } : {}),
      },
    }),
    prisma.deliveryItem.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { deletedAt: null, delivery: { deletedAt: null } } : {}),
      },
    }),
    // This item as a component of furniture (the parent furniture's own BOM is
    // owned by the furniture and does not block).
    prisma.furnitureBomItem.count({
      where: { inventoryItemId: itemId, ...(live ? { furniture: { deletedAt: null } } : {}) },
    }),
    prisma.supplierItemAlias.count({
      where: { inventoryItemId: itemId, ...(live ? { deletedAt: null } : {}) },
    }),
    prisma.supplierPriceMovement.count({
      where: { inventoryItemId: itemId, ...(live ? { deletedAt: null } : {}) },
    }),
    // Collection pickup lines (#662).
    prisma.collectionPickupLine.count({
      where: {
        inventoryItemId: itemId,
        ...(live ? { pickup: { deletedAt: null } } : {}),
      },
    }),
  ])

  const kinds: InventoryBlockerKind[] = [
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

  return sortInventoryBlockers(
    kinds
      .map((kind, i) => ({ kind, count: counts[i] }))
      .filter((row) => row.count > 0)
      .map((row) => ({
        kind: row.kind,
        count: row.count,
        label: describeInventoryBlocker(row.kind, row.count),
        href: INVENTORY_BLOCKER_HREF[row.kind],
      })),
  )
}

/**
 * Where-used detail for a live inventory item (#703): recipes that use it,
 * menu products linked to it, serves that draw it directly or through a recipe
 * (with serve label/method and the product's how-to-serve), and menus that
 * list it. Soft-deleted rows and parents are ignored everywhere — this is the
 * readable breakdown behind the worker product detail, not delete protection
 * (findInventoryBlockers stays the delete gate).
 */
export async function getInventoryUsageDetail(itemId: string): Promise<InventoryUsageDetail> {
  const [recipeLines, productLinks, serveRows, menuLines] = await Promise.all([
    prisma.recipeLineItem.findMany({
      where: { inventoryItemId: itemId, recipe: { deletedAt: null } },
      select: { recipe: { select: { id: true, name: true } } },
    }),
    prisma.menuItemInventoryItem.findMany({
      where: {
        inventoryItemId: itemId,
        deletedAt: null,
        menuItem: { deletedAt: null },
      },
      select: { menuItem: { select: { id: true, name: true, howToServe: true } } },
    }),
    prisma.menuItemServe.findMany({
      where: {
        deletedAt: null,
        menuItem: { deletedAt: null },
        OR: [
          { inventoryItemId: itemId },
          {
            recipe: {
              deletedAt: null,
              lineItems: { some: { inventoryItemId: itemId } },
            },
          },
        ],
      },
      select: {
        id: true,
        label: true,
        method: true,
        menuItem: { select: { id: true, name: true, howToServe: true } },
        recipe: { select: { id: true, name: true } },
      },
    }),
    prisma.menuMenuItem.findMany({
      where: { inventoryItemId: itemId, menu: { deletedAt: null } },
      select: { menu: { select: { id: true, name: true } } },
    }),
  ])

  const recipeMap = new Map<string, InventoryUsageRecipe>()
  for (const row of recipeLines) {
    if (row.recipe && !recipeMap.has(row.recipe.id)) {
      recipeMap.set(row.recipe.id, { id: row.recipe.id, name: row.recipe.name })
    }
  }

  const productMap = new Map<string, InventoryUsageProduct>()
  for (const row of productLinks) {
    const product = row.menuItem
    if (product && !productMap.has(product.id)) {
      productMap.set(product.id, {
        id: product.id,
        name: product.name,
        howToServe: product.howToServe ?? null,
      })
    }
  }

  const serveMap = new Map<string, InventoryUsageServe>()
  for (const row of serveRows) {
    if (!row.menuItem || serveMap.has(row.id)) continue
    serveMap.set(row.id, {
      id: row.id,
      menuItemId: row.menuItem.id,
      menuItemName: row.menuItem.name,
      label: row.label ?? null,
      method: row.method,
      howToServe: row.menuItem.howToServe ?? null,
      recipeId: row.recipe?.id ?? null,
      recipeName: row.recipe?.name ?? null,
    })
  }

  const menuMap = new Map<string, InventoryUsageMenu>()
  for (const row of menuLines) {
    if (row.menu && !menuMap.has(row.menu.id)) {
      menuMap.set(row.menu.id, { id: row.menu.id, name: row.menu.name })
    }
  }

  const recipes = [...recipeMap.values()].sort((a, b) => a.name.localeCompare(b.name))
  const products = [...productMap.values()].sort((a, b) => a.name.localeCompare(b.name))
  const serves = [...serveMap.values()].sort((a, b) =>
    a.menuItemName.localeCompare(b.menuItemName),
  )
  const menus = [...menuMap.values()].sort((a, b) => a.name.localeCompare(b.name))

  return {
    recipes,
    products,
    serves,
    menus,
    summary: {
      recipeCount: recipes.length,
      productCount: products.length,
      serveCount: serves.length,
      menuCount: menus.length,
    },
  }
}
