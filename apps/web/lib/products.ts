// The PRODUCTS catalogue read shape (#666 Phase 4) — pure types + display and
// filter helpers. Prisma-free so the route, the PRODUCTS page and tests share
// one definition. See MENUS.md §13.
//
// One catalogue row per underlying record:
//   PURCHASED = a live stock `InventoryItem` (not a made recipe's backing item)
//   MADE      = a live `Recipe` (optionally backed by a stocked `InventoryItem`)
//   SOLD      = a live `MenuItem` (local or shared in from another venue)

export type ProductKind = 'PURCHASED' | 'MADE' | 'SOLD'
export type ProductFilter = 'ALL' | ProductKind

export const PRODUCT_FILTERS: { id: ProductFilter; label: string }[] = [
  { id: 'ALL', label: 'ALL' },
  { id: 'PURCHASED', label: 'PURCHASED' },
  { id: 'MADE', label: 'MADE' },
  { id: 'SOLD', label: 'SOLD' },
]

export function isProductKind(value: unknown): value is ProductKind {
  return value === 'PURCHASED' || value === 'MADE' || value === 'SOLD'
}

/** `?kind=` query parser — anything unrecognised falls back to ALL. */
export function normaliseProductFilter(raw: unknown): ProductFilter {
  const value = String(raw ?? '').trim().toUpperCase()
  return isProductKind(value) ? value : 'ALL'
}

export interface StockOnHand {
  qty: number
  /** Unit label (the live balance's unit when set, else the item's unit). */
  unit: string
  /** LEDGER = a live `StockBalance.qty`; TOTAL = `InventoryItem.totalQty` fallback. */
  source: 'LEDGER' | 'TOTAL'
}

export interface StockItemLikeForOnHand {
  totalQty?: number | null
  unit?: string | null
  stockBalance?: { qty: number; unit?: string | null; deletedAt?: Date | string | null } | null
}

/** `StockBalance.qty` when a live balance row exists, else `totalQty`. */
export function stockOnHandFor(item: StockItemLikeForOnHand | null | undefined): StockOnHand | null {
  if (!item) return null
  const balance = item.stockBalance && !item.stockBalance.deletedAt ? item.stockBalance : null
  if (balance && Number.isFinite(balance.qty)) {
    return {
      qty: balance.qty,
      unit: balance.unit || item.unit || '',
      source: 'LEDGER',
    }
  }
  const qty = Number(item.totalQty ?? 0)
  return {
    qty: Number.isFinite(qty) ? qty : 0,
    unit: item.unit || '',
    source: 'TOTAL',
  }
}

/** "12 EA" / "2.5 L" / "—" */
export function formatStockOnHand(soh: StockOnHand | null | undefined): string {
  if (!soh) return '—'
  const n = Number.isFinite(soh.qty) ? Math.round(soh.qty * 1000) / 1000 : 0
  const qty = String(n)
  return soh.unit ? `${qty} ${soh.unit}` : qty
}

export interface ProductBuildLine {
  id: string
  kind: 'STOCK' | 'RECIPE' | 'PANTRY'
  targetId: string | null
  name: string
  qty: number
  uomName: string | null
  notes: string | null
}

export interface ProductBuild {
  recipeId: string
  recipeName: string
  yieldQty: number
  yieldUnit: string | null
  lines: ProductBuildLine[]
}

export interface ProductServePricePeriod {
  label: string | null
  price: number
  dayOfWeek: number
  fromTime: string
  toTime: string | null
}

export interface ProductServe {
  id: string
  label: string | null
  method: string
  qty: number
  uomName: string | null
  targetKind: 'RECIPE' | 'STOCK' | null
  targetId: string | null
  targetName: string | null
  swiftPosId: string | null
  price: number | null
  pricePeriods: ProductServePricePeriod[]
}

export interface ProductOptionChoice {
  id: string
  groupId: string
  groupName: string
  name: string
  action: 'ADD' | 'REMOVE'
  priceDelta: number
  swiftPosCode: string | null
  isDefault: boolean
  targetKind: 'PRODUCT' | 'RECIPE' | 'STOCK' | null
  targetId: string | null
  targetName: string | null
}

export interface ProductOptionGroup {
  id: string
  name: string
  minSelect: number
  maxSelect: number
  choices: ProductOptionChoice[]
}

export interface ProductRecipeLineUse {
  id: string
  recipeId: string
  recipeName: string
  qty: number
  uomName: string | null
}

export interface ProductServeUse {
  id: string
  menuItemId: string
  menuItemName: string
  label: string | null
  swiftPosId: string | null
}

export interface ProductOptionUse {
  id: string
  menuItemId: string
  menuItemName: string
  groupName: string
  choiceName: string
  action: 'ADD' | 'REMOVE'
  swiftPosCode: string | null
}

export interface ProductMenuUse {
  menuId: string
  menuName: string
  lineName: string | null
  /** True for an existing stock `MenuMenuItem.inventoryItemId` line (#666 Phase 4 legacy). */
  legacyStockLine: boolean
}

export interface ProductUse {
  id: string
  name: string
  swiftPosId: string | null
}

export interface ProductUsedIn {
  recipeLines: ProductRecipeLineUse[]
  serves: ProductServeUse[]
  optionChoices: ProductOptionUse[]
  menus: ProductMenuUse[]
  products: ProductUse[]
}

export interface ProductUsageCounts {
  recipeLines: number
  serves: number
  optionChoices: number
  menus: number
  products: number
}

export interface ProductPosCode {
  code: string
  source: 'PRODUCT' | 'SERVE' | 'OPTION'
  label: string
}

export interface ProductSupplier {
  id: string
  name: string
}

export interface ProductKeg {
  sizeLitres: number | null
  brand: string | null
}

export interface ProductSize {
  label: string
  price: number
}

export interface ProductCard {
  /** Raw record id (`InventoryItem` / `Recipe` / `MenuItem`); `kind` disambiguates. */
  id: string
  kind: ProductKind
  name: string
  isActive: boolean
  categoryName: string | null
  unit: string | null
  stockOnHand: StockOnHand | null
  supplier: ProductSupplier | null
  keg: ProductKeg | null
  collectionPartner: string | null
  costPrice: number | null
  yieldQty: number | null
  yieldUnit: string | null
  /** The backing stock item when a MADE recipe is stocked. */
  stockedRecipe: { itemId: string; itemName: string } | null
  price: number | null
  variations: ProductSize[]
  swiftPosId: string | null
  isShared: boolean
  sharedFromVenueId: string | null
  sharedFromVenueName: string | null
  build: ProductBuild | null
  serves: ProductServe[]
  optionGroups: ProductOptionGroup[]
  posCodes: ProductPosCode[]
  usedIn: ProductUsedIn
  usageCounts: ProductUsageCounts
}

export interface ProductsResponse {
  venueId: string
  products: ProductCard[]
}

export function productMatchesFilter(product: ProductCard, filter: ProductFilter): boolean {
  return filter === 'ALL' || product.kind === filter
}

/** Search by name, POS codes (product / serves / options) and key labels. */
export function productMatchesSearch(product: ProductCard, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack: string[] = [
    product.name,
    product.swiftPosId ?? '',
    product.categoryName ?? '',
    product.unit ?? '',
    product.supplier?.name ?? '',
    product.collectionPartner ?? '',
    ...product.posCodes.map((p) => `${p.code} ${p.label}`),
    ...product.serves.flatMap((s) => [s.label ?? '', s.swiftPosId ?? '', s.targetName ?? '']),
    ...product.optionGroups.flatMap((g) =>
      g.choices.flatMap((c) => [g.name, c.name, c.swiftPosCode ?? '', c.targetName ?? '']),
    ),
  ]
  return haystack.some((text) => text.toLowerCase().includes(q))
}

export function filterProducts(
  products: readonly ProductCard[],
  filter: ProductFilter,
  query: string,
): ProductCard[] {
  return products.filter(
    (product) => productMatchesFilter(product, filter) && productMatchesSearch(product, query),
  )
}
