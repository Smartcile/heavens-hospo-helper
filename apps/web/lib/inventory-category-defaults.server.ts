// Built-in inventory categories — shared by the categories GET (lazy seed) and
// the SwiftPOS product import transaction so a fresh venue always has the
// standard categories available. See MENUS.md §8 / §379.

import { prisma, type Prisma } from '@hospo-ops/db'

export interface BuiltInInventoryCategory {
  name: string
  tab: string | null
  showDeepFields: boolean
  showEquipmentFields: boolean
}

export const BUILT_IN_INVENTORY_CATEGORIES: BuiltInInventoryCategory[] = [
  // FOOD
  { name: 'PROTEIN', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  { name: 'DAIRY', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  { name: 'PRODUCE', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  { name: 'DRY GOODS', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  { name: 'BAKERY', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  { name: 'CONDIMENTS', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  // Made-in-house products (#666 Phase 2a) — the default backing stock category.
  { name: 'MADE / PREP', tab: 'FOOD', showDeepFields: true, showEquipmentFields: false },
  // BEVERAGE
  { name: 'LIQUOR', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  { name: 'WINE', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  { name: 'BEER', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  { name: 'SOFT DRINK', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  { name: 'JUICE', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  { name: 'COFFEE', tab: 'BEVERAGE', showDeepFields: true, showEquipmentFields: false },
  // OTHER (equipment, utensils, etc.)
  { name: 'CUTLERY', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'GLASSWARE', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'LINEN', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'BARWARE', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'CROCKERY', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'CLEANING', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'MISCELLANEOUS', tab: null, showDeepFields: false, showEquipmentFields: true },
  { name: 'TABLES', tab: null, showDeepFields: false, showEquipmentFields: true },
]

export const BUILT_IN_INVENTORY_CATEGORY_NAMES = BUILT_IN_INVENTORY_CATEGORIES.map((c) => c.name)

/** Built-in category used as the default backing stock for a stocked recipe (#666). */
export const MADE_PREP_CATEGORY_NAME = 'MADE / PREP'

type InventoryCategoryClient = Pick<Prisma.TransactionClient, 'inventoryCategory'>

/** Create any missing global built-in categories (idempotent). */
export async function ensureBuiltInInventoryCategories(
  client: InventoryCategoryClient = prisma,
): Promise<void> {
  const current = await client.inventoryCategory.findMany({
    where: { name: { in: BUILT_IN_INVENTORY_CATEGORY_NAMES }, deletedAt: null },
  })
  const currentNames = new Set(current.map((c) => c.name))
  for (const bi of BUILT_IN_INVENTORY_CATEGORIES) {
    if (currentNames.has(bi.name)) continue
    await client.inventoryCategory.create({
      data: {
        name: bi.name,
        tab: bi.tab,
        showDeepFields: bi.showDeepFields,
        showEquipmentFields: bi.showEquipmentFields,
        isBuiltIn: true,
        venueId: null,
      },
    })
  }
}

/**
 * Ensure the global built-in MADE / PREP category exists and return it
 * (#666 Phase 2a — the default backing stock category for a stocked recipe).
 */
export async function ensureMadePrepCategory(
  client: InventoryCategoryClient = prisma,
): Promise<{ id: string; name: string }> {
  const existing = await client.inventoryCategory.findFirst({
    where: { name: MADE_PREP_CATEGORY_NAME, venueId: null, deletedAt: null },
    select: { id: true, name: true },
  })
  if (existing) return existing
  const created = await client.inventoryCategory.create({
    data: {
      name: MADE_PREP_CATEGORY_NAME,
      tab: 'FOOD',
      showDeepFields: true,
      showEquipmentFields: false,
      isBuiltIn: true,
      venueId: null,
    },
    select: { id: true, name: true },
  })
  return created
}
