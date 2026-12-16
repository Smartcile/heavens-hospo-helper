// Pure planner for importing SwiftPOS products as local recipes or stock items
// (each also creates a local MenuItem carrying the SwiftPOS code). No Prisma,
// no network — shared by the import modal and the POST route. See MENUS.md §8.

import { normaliseImportKey } from '@/lib/import/similarity'
import {
  codeConflictMessage,
  codeKey,
  findCodeHolder,
} from '@/lib/swiftpos-link-planner'

export type ProductImportTarget = 'RECIPE' | 'STOCK' | 'RETAIL'

export interface ProductImportRowInput {
  inventoryCode: string
  description?: string | null
  /** Edited local name; blank falls back to `suggestLocalName(row)`. */
  localName?: string | null
  price?: number | string | null
  category?: string | null
  masterGroupName?: string | null
  printGroupName?: string | null
  active?: boolean
  discontinued?: boolean
  target: ProductImportTarget
  categoryId?: string | null
}

export interface ProductImportMenuItemRef {
  id: string
  name: string
  swiftPosId: string | null
}

export interface ProductImportNamedRef {
  id: string
  name: string
}

export interface ProductImportCategoryRef {
  id: string
  name: string
  isActive?: boolean
}

export interface ProductImportContext {
  menuItems: ProductImportMenuItemRef[]
  recipes: ProductImportNamedRef[]
  inventoryItems: ProductImportNamedRef[]
  categories: ProductImportCategoryRef[]
}

export type ProductImportConflictCode =
  | 'BLANK_CODE'
  | 'CODE_TAKEN'
  | 'CODE_REPEATED'
  | 'NAME_REPEATED'
  | 'RECIPE_NAME_EXISTS'
  | 'INVENTORY_NAME_EXISTS'
  | 'MENU_ITEM_NAME_EXISTS'
  | 'CATEGORY_REQUIRED'
  | 'UNKNOWN_CATEGORY'

export type ProductImportWarning = 'DISCONTINUED' | 'INACTIVE'

export interface ProductImportConflict {
  code: ProductImportConflictCode
  message: string
  holder?: { id: string; name: string }
}

export interface PlannedProductImportRow {
  index: number
  inventoryCode: string
  localName: string
  target: ProductImportTarget
  price: number
  categoryId: string | null
  status: 'READY' | 'CONFLICT'
  conflicts: ProductImportConflict[]
  warnings: ProductImportWarning[]
}

export interface ProductImportConflictRow {
  index: number
  inventoryCode: string
  localName: string
  target: ProductImportTarget
  code: ProductImportConflictCode
  message: string
  holder?: { id: string; name: string }
}

export interface ProductImportCounts {
  total: number
  ready: number
  conflict: number
  recipes: number
  stock: number
  retail: number
}

export interface ProductImportPlan {
  rows: PlannedProductImportRow[]
  counts: ProductImportCounts
  conflicts: ProductImportConflictRow[]
  canApply: boolean
}

/** Local product name: description, else code — whitespace-collapsed, UPPERCASE. */
export function suggestLocalName(product: {
  description?: string | null
  inventoryCode?: string | null
}): string {
  return normaliseImportKey(product.description) || normaliseImportKey(product.inventoryCode)
}

/** Local name for a row: the edited name when supplied, else `suggestLocalName`. */
export function resolveImportLocalName(row: {
  localName?: string | null
  description?: string | null
  inventoryCode?: string | null
}): string {
  return normaliseImportKey(row.localName) || suggestLocalName(row)
}

/** POS price copied as-is when finite and non-negative, else 0. */
export function normaliseImportPrice(value: unknown): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/**
 * Default inventory category for a stock import: the most common exact
 * (case-insensitive) match between the selected POS rows' category / master
 * group / print group and the live categories. Returns null when no row
 * matches — the selector stays blank and APPLY is blocked until chosen.
 */
export function suggestInventoryCategoryId(
  rows: Pick<ProductImportRowInput, 'category' | 'masterGroupName' | 'printGroupName'>[],
  categories: ProductImportCategoryRef[],
): string | null {
  const byName = new Map<string, ProductImportCategoryRef>()
  for (const category of categories) {
    if (category.isActive === false) continue
    const key = normaliseImportKey(category.name)
    if (!key || byName.has(key)) continue
    byName.set(key, category)
  }

  const counts = new Map<string, { count: number; name: string }>()
  for (const row of rows) {
    for (const raw of [row.category, row.masterGroupName, row.printGroupName]) {
      const key = normaliseImportKey(raw)
      if (!key) continue
      const category = byName.get(key)
      if (!category) continue
      const entry = counts.get(category.id) ?? { count: 0, name: category.name }
      entry.count += 1
      counts.set(category.id, entry)
    }
  }

  let best: { id: string; count: number; name: string } | null = null
  for (const [id, entry] of counts) {
    const candidate = { id, count: entry.count, name: entry.name }
    if (
      !best ||
      candidate.count > best.count ||
      (candidate.count === best.count &&
        (candidate.name.localeCompare(best.name) < 0 ||
          (candidate.name === best.name && candidate.id.localeCompare(best.id) < 0)))
    ) {
      best = candidate
    }
  }
  return best?.id ?? null
}

function conflictMessage(
  code: ProductImportConflictCode,
  inventoryCode: string,
  holderName: string | null,
): string {
  switch (code) {
    case 'BLANK_CODE':
      return 'SWIFTPOS CODE REQUIRED'
    case 'CODE_TAKEN':
      return codeConflictMessage(holderName ?? 'ANOTHER PRODUCT', inventoryCode)
    case 'CODE_REPEATED':
      return 'SWIFTPOS CODE APPEARS MORE THAN ONCE'
    case 'NAME_REPEATED':
      return 'LOCAL NAME APPEARS MORE THAN ONCE'
    case 'RECIPE_NAME_EXISTS':
      return 'A RECIPE WITH THIS NAME ALREADY EXISTS'
    case 'INVENTORY_NAME_EXISTS':
      return 'AN INVENTORY ITEM WITH THIS NAME ALREADY EXISTS'
    case 'MENU_ITEM_NAME_EXISTS':
      return 'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD'
    case 'CATEGORY_REQUIRED':
      return 'INVENTORY CATEGORY REQUIRED'
    case 'UNKNOWN_CATEGORY':
      return 'INVENTORY CATEGORY NOT AVAILABLE'
  }
}

/**
 * Plan a SwiftPOS product import batch. All-or-nothing: `canApply` is false
 * whenever any row conflicts. The server re-runs the same planner against a
 * fresh read inside one transaction before writing.
 */
export function planProductImports(
  rows: ProductImportRowInput[],
  ctx: ProductImportContext,
): ProductImportPlan {
  const normalized = rows.map((row, index) => {
    const inventoryCode = String(row.inventoryCode ?? '').trim()
    const key = codeKey(inventoryCode)
    const localName = resolveImportLocalName(row)
    const needsCategory = row.target === 'STOCK' || row.target === 'RETAIL'
    return {
      index,
      row,
      inventoryCode,
      key,
      localName,
      nameKey: normaliseImportKey(localName),
      target: row.target,
      needsCategory,
      categoryId: needsCategory ? String(row.categoryId ?? '').trim() : '',
    }
  })

  const codeCounts = new Map<string, number>()
  const nameCounts = new Map<string, number>()
  for (const row of normalized) {
    if (row.key) codeCounts.set(row.key, (codeCounts.get(row.key) ?? 0) + 1)
    if (row.nameKey) nameCounts.set(row.nameKey, (nameCounts.get(row.nameKey) ?? 0) + 1)
  }

  const categoryById = new Map(ctx.categories.map((c) => [c.id, c]))
  const recipeByName = new Map(ctx.recipes.map((r) => [normaliseImportKey(r.name), r]))
  const inventoryItemByName = new Map(
    ctx.inventoryItems.map((item) => [normaliseImportKey(item.name), item]),
  )
  const menuItemByName = new Map(
    ctx.menuItems.map((item) => [normaliseImportKey(item.name), item]),
  )

  const planned: PlannedProductImportRow[] = normalized.map((entry) => {
    const { row, inventoryCode, key, localName, nameKey, target, needsCategory, categoryId } = entry
    const conflicts: ProductImportConflict[] = []
    const addConflict = (
      code: ProductImportConflictCode,
      holder?: { id: string; name: string },
    ): void => {
      conflicts.push({
        code,
        message: conflictMessage(code, inventoryCode, holder?.name ?? null),
        ...(holder ? { holder } : {}),
      })
    }

    if (!key) {
      addConflict('BLANK_CODE')
    } else {
      if ((codeCounts.get(key) ?? 0) > 1) addConflict('CODE_REPEATED')
      const holder = findCodeHolder(ctx.menuItems, null, inventoryCode)
      if (holder) addConflict('CODE_TAKEN', holder)
    }

    if (nameKey) {
      if ((nameCounts.get(nameKey) ?? 0) > 1) addConflict('NAME_REPEATED')
      const existingMenuItem = menuItemByName.get(nameKey)
      if (existingMenuItem) {
        addConflict('MENU_ITEM_NAME_EXISTS', {
          id: existingMenuItem.id,
          name: existingMenuItem.name,
        })
      }
      if (target === 'RECIPE') {
        const existingRecipe = recipeByName.get(nameKey)
        if (existingRecipe) {
          addConflict('RECIPE_NAME_EXISTS', {
            id: existingRecipe.id,
            name: existingRecipe.name,
          })
        }
      } else if (needsCategory) {
        const existingItem = inventoryItemByName.get(nameKey)
        if (existingItem) {
          addConflict('INVENTORY_NAME_EXISTS', {
            id: existingItem.id,
            name: existingItem.name,
          })
        }
      }
    }

    if (needsCategory) {
      if (!categoryId) {
        addConflict('CATEGORY_REQUIRED')
      } else {
        const category = categoryById.get(categoryId)
        if (!category || category.isActive === false) addConflict('UNKNOWN_CATEGORY')
      }
    }

    const warnings: ProductImportWarning[] = []
    if (row.discontinued === true) warnings.push('DISCONTINUED')
    if (row.active === false) warnings.push('INACTIVE')

    return {
      index: entry.index,
      inventoryCode,
      localName,
      target,
      price: normaliseImportPrice(row.price),
      categoryId: needsCategory ? categoryId || null : null,
      status: conflicts.length > 0 ? 'CONFLICT' : 'READY',
      conflicts,
      warnings,
    }
  })

  const conflicts: ProductImportConflictRow[] = []
  for (const row of planned) {
    for (const conflict of row.conflicts) {
      conflicts.push({
        index: row.index,
        inventoryCode: row.inventoryCode,
        localName: row.localName,
        target: row.target,
        code: conflict.code,
        message: conflict.message,
        ...(conflict.holder ? { holder: conflict.holder } : {}),
      })
    }
  }

  const counts: ProductImportCounts = {
    total: planned.length,
    ready: planned.filter((r) => r.status === 'READY').length,
    conflict: planned.filter((r) => r.status === 'CONFLICT').length,
    recipes: planned.filter((r) => r.target === 'RECIPE').length,
    stock: planned.filter((r) => r.target === 'STOCK').length,
    retail: planned.filter((r) => r.target === 'RETAIL').length,
  }

  return {
    rows: planned,
    counts,
    conflicts,
    canApply: planned.length > 0 && counts.conflict === 0,
  }
}
