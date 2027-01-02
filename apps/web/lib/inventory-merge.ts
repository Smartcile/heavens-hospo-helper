// Pure inventory-item merge planner (#705). Prisma-free and client-safe:
// the preview route, the apply transaction and the merge modal all share these
// rules. The server half (`inventory-merge.server.ts`) loads the rows, calls the
// planner inside one `$transaction`, and executes `plan.operations` in order
// (deletes → re-points → updates), then patches the master, soft-deletes the
// duplicates and writes one `RecordMergeEvent` audit row.
//
// Merge is irreversible in-app: duplicates are soft-deleted, never hard-deleted,
// and a later restore is blocked while a RecordMergeEvent lists the id.

export type InventoryMergeFieldKind = 'TEXT' | 'NUMBER' | 'BOOL' | 'DATE' | 'JSON' | 'SELECT'
export type InventoryMergeDefaultRule = 'MASTER' | 'SUM'

export interface InventoryMergeFieldSpec {
  key: string
  label: string
  kind: InventoryMergeFieldKind
  nullable?: boolean
  defaultRule: InventoryMergeDefaultRule
}

/** Source id used for the default SUM choice on `totalQty`. */
export const INVENTORY_MERGE_SUM_SOURCE = '__SUM__'

/** Columns that belong to a record's identity and never participate in a merge. */
export const INVENTORY_MERGE_IMMUTABLE_FIELDS = [
  'id',
  'venueId',
  'createdAt',
  'updatedAt',
  'deletedAt',
] as const

/**
 * Every editable scalar InventoryItem column. Default rule = master value; a
 * blank master field is filled from the first duplicate that has a value.
 * `totalQty` defaults to the SUM of all merged records (editable override).
 */
export const INVENTORY_MERGE_FIELDS: InventoryMergeFieldSpec[] = [
  { key: 'name', label: 'NAME', kind: 'TEXT', defaultRule: 'MASTER' },
  { key: 'categoryId', label: 'CATEGORY', kind: 'SELECT', defaultRule: 'MASTER' },
  { key: 'unit', label: 'UNIT', kind: 'TEXT', defaultRule: 'MASTER' },
  { key: 'defaultParLevel', label: 'PAR LEVEL', kind: 'NUMBER', defaultRule: 'MASTER' },
  { key: 'totalQty', label: 'TOTAL QTY', kind: 'NUMBER', defaultRule: 'SUM' },
  { key: 'furnitureType', label: 'FURNITURE TYPE', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'elementWidth', label: 'ELEMENT WIDTH', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'elementDepth', label: 'ELEMENT DEPTH', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'elementShape', label: 'ELEMENT SHAPE', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'elementVertices', label: 'ELEMENT VERTICES', kind: 'JSON', nullable: true, defaultRule: 'MASTER' },
  { key: 'defaultColour', label: 'DEFAULT COLOUR', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'defaultChairCount', label: 'DEFAULT CHAIR COUNT', kind: 'NUMBER', defaultRule: 'MASTER' },
  { key: 'seatingDensity', label: 'SEATING DENSITY', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'maxHeadChairs', label: 'MAX HEAD CHAIRS', kind: 'NUMBER', defaultRule: 'MASTER' },
  { key: 'tableNumbers', label: 'TABLE NUMBERS', kind: 'JSON', nullable: true, defaultRule: 'MASTER' },
  { key: 'chairItemId', label: 'CHAIR ITEM', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'isActive', label: 'ACTIVE', kind: 'BOOL', defaultRule: 'MASTER' },
  { key: 'supplierId', label: 'SUPPLIER', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'countingUnitId', label: 'COUNTING UOM', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'countingUnitQty', label: 'COUNTING UNIT QTY', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'orderingUnitId', label: 'ORDERING UOM', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'orderingUnitQty', label: 'ORDERING UNIT QTY', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'parLevelUnitId', label: 'PAR LEVEL UOM', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'yieldPercentage', label: 'YIELD %', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'costPrice', label: 'COST PRICE', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'expiryDate', label: 'EXPIRY DATE', kind: 'DATE', nullable: true, defaultRule: 'MASTER' },
  { key: 'fallbackCategoryId', label: 'FALLBACK CATEGORY', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'shelfLifeDays', label: 'SHELF LIFE DAYS', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'canFreeze', label: 'CAN FREEZE', kind: 'BOOL', defaultRule: 'MASTER' },
  { key: 'freezerShelfLifeDays', label: 'FREEZER SHELF LIFE DAYS', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'storageType', label: 'STORAGE TYPE', kind: 'TEXT', defaultRule: 'MASTER' },
  { key: 'densityGramsPerMl', label: 'DENSITY (G/ML)', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'weightPerUnitGrams', label: 'WEIGHT PER UNIT (G)', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'allergyInfo', label: 'ALLERGENS', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'imageUrls', label: 'IMAGES', kind: 'JSON', nullable: true, defaultRule: 'MASTER' },
  { key: 'storageSectionId', label: 'STORAGE SECTION', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
  { key: 'storageNotes', label: 'STORAGE NOTES', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'serialNumber', label: 'SERIAL NUMBER', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'purchaseDate', label: 'PURCHASE DATE', kind: 'DATE', nullable: true, defaultRule: 'MASTER' },
  { key: 'warrantyExpiry', label: 'WARRANTY EXPIRY', kind: 'DATE', nullable: true, defaultRule: 'MASTER' },
  { key: 'serviceIntervalDays', label: 'SERVICE INTERVAL DAYS', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'lastServicedAt', label: 'LAST SERVICED', kind: 'DATE', nullable: true, defaultRule: 'MASTER' },
  { key: 'nextServiceAt', label: 'NEXT SERVICE', kind: 'DATE', nullable: true, defaultRule: 'MASTER' },
  { key: 'maintenanceNotes', label: 'MAINTENANCE NOTES', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'alternativeSupplierIds', label: 'ALT. SUPPLIERS', kind: 'JSON', nullable: true, defaultRule: 'MASTER' },
  { key: 'kegSizeLitres', label: 'KEG SIZE (L)', kind: 'NUMBER', nullable: true, defaultRule: 'MASTER' },
  { key: 'kegBrand', label: 'KEG BRAND', kind: 'TEXT', nullable: true, defaultRule: 'MASTER' },
  { key: 'collectionPartnerId', label: 'COLLECTION PARTNER', kind: 'SELECT', nullable: true, defaultRule: 'MASTER' },
]

export const INVENTORY_MERGE_FIELD_BY_KEY: Record<string, InventoryMergeFieldSpec> = Object.fromEntries(
  INVENTORY_MERGE_FIELDS.map((field) => [field.key, field]),
)

export const INVENTORY_MERGE_FIELD_KEYS = INVENTORY_MERGE_FIELDS.map((field) => field.key)

export interface InventoryMergeRecord {
  id: string
  venueId: string
  name?: string | null
  updatedAt?: string | Date | null
  deletedAt?: string | Date | null
  [key: string]: unknown
}

// --- Reference rows (loaded by the server half; only the fields the planner needs)

export type MergeRowId = { id: string }

export interface InventoryItemBarcodeMergeRow extends MergeRowId {
  inventoryItemId: string
  code: string
  label?: string | null
  deletedAt?: string | Date | null
}
export interface ItemStorageLocationMergeRow extends MergeRowId {
  inventoryItemId: string
  sectionId: string
  qty?: number | null
  notes?: string | null
  deletedAt?: string | Date | null
}
export interface MenuItemInventoryItemMergeRow extends MergeRowId {
  menuItemId: string
  inventoryItemId: string
  qty?: number | null
  note?: string | null
  qtyBasis?: string | null
  deletedAt?: string | Date | null
}
export interface AssetServiceSupplierMergeRow extends MergeRowId {
  inventoryItemId: string
  supplierId: string
  note?: string | null
}
export interface ElementInventoryItemMergeRow extends MergeRowId {
  elementId: string
  itemId: string
  quantity?: number
}
export interface TableProfileItemMergeRow extends MergeRowId {
  tableProfileId: string
  inventoryItemId: string
}
export interface StocktakeLineItemMergeRow extends MergeRowId {
  recordId: string
  itemId: string
  countedQuantity: number
  expectedQuantity: number
}
export interface SupplierItemCodeMergeRow extends MergeRowId {
  supplierId: string
  inventoryItemId: string
  isPreferred?: boolean
  deletedAt?: string | Date | null
}
export interface MenuItemServeMergeRow extends MergeRowId {
  menuItemId: string
  inventoryItemId: string
  deletedAt?: string | Date | null
}
export interface MenuItemOptionChoiceMergeRow extends MergeRowId {
  inventoryItemId: string
  deletedAt?: string | Date | null
}
export interface MenuMenuItemMergeRow extends MergeRowId {
  menuId: string
  inventoryItemId: string
}
export interface RecipeLineItemMergeRow extends MergeRowId {
  recipeId: string
  inventoryItemId: string
}
export interface ItemRefMergeRow extends MergeRowId {
  inventoryItemId: string
  deletedAt?: string | Date | null
  [key: string]: unknown
}
export interface CollectionPickupLineMergeRow extends MergeRowId {
  pickupId: string
  inventoryItemId: string
  qty: number
}
export interface TaskLinkedItemMergeRow extends MergeRowId {
  linkedItemId: string
}
export interface StepInventoryItemMergeRow extends MergeRowId {
  stepId: string
  itemId: string
}
export interface RecipeStockMergeRow extends MergeRowId {
  stockItemId: string
}
export interface StockLedgerMergeRow extends MergeRowId {
  inventoryItemId: string
}
export interface FurnitureBomItemMergeRow extends MergeRowId {
  furnitureItemId: string
  inventoryItemId: string
}
export interface SetupItemMergeRow extends MergeRowId {
  furnitureItemId: string
}
export interface ChairItemRefMergeRow extends MergeRowId {
  chairItemId: string | null
}
export interface GuideStepLinkMergeRow extends MergeRowId {
  stepId: string
  kind: string
  targetId: string
}

export interface InventoryMergeReferences {
  inventoryItemBarcode?: InventoryItemBarcodeMergeRow[]
  itemStorageLocation?: ItemStorageLocationMergeRow[]
  menuItemInventoryItem?: MenuItemInventoryItemMergeRow[]
  assetServiceSupplier?: AssetServiceSupplierMergeRow[]
  elementInventoryItem?: ElementInventoryItemMergeRow[]
  tableProfileItem?: TableProfileItemMergeRow[]
  stocktakeLineItem?: StocktakeLineItemMergeRow[]
  supplierItemCode?: SupplierItemCodeMergeRow[]
  menuItemServe?: MenuItemServeMergeRow[]
  menuItemOptionChoice?: MenuItemOptionChoiceMergeRow[]
  menuMenuItem?: MenuMenuItemMergeRow[]
  recipeLineItem?: RecipeLineItemMergeRow[]
  purchaseOrderLine?: ItemRefMergeRow[]
  supplierInvoiceLine?: ItemRefMergeRow[]
  deliveryItem?: ItemRefMergeRow[]
  supplierItemAlias?: ItemRefMergeRow[]
  supplierPriceMovement?: ItemRefMergeRow[]
  collectionPickupLine?: CollectionPickupLineMergeRow[]
  maintenanceLog?: ItemRefMergeRow[]
  task?: TaskLinkedItemMergeRow[]
  foodSafetyRecord?: ItemRefMergeRow[]
  stepInventoryItem?: StepInventoryItemMergeRow[]
  recipe?: RecipeStockMergeRow[]
  stockMovement?: StockLedgerMergeRow[]
  stockBalance?: StockLedgerMergeRow[]
  furnitureBomItem?: FurnitureBomItemMergeRow[]
  setupItem?: SetupItemMergeRow[]
  inventoryItem?: ChairItemRefMergeRow[]
  guideStepLink?: GuideStepLinkMergeRow[]
}

export type InventoryMergeTable =
  | 'inventoryItem'
  | 'inventoryItemBarcode'
  | 'itemStorageLocation'
  | 'menuItemInventoryItem'
  | 'assetServiceSupplier'
  | 'elementInventoryItem'
  | 'tableProfileItem'
  | 'stocktakeLineItem'
  | 'stockMovement'
  | 'stockBalance'
  | 'supplierItemCode'
  | 'menuItemServe'
  | 'menuItemOptionChoice'
  | 'menuMenuItem'
  | 'recipeLineItem'
  | 'purchaseOrderLine'
  | 'supplierInvoiceLine'
  | 'deliveryItem'
  | 'supplierItemAlias'
  | 'supplierPriceMovement'
  | 'collectionPickupLine'
  | 'maintenanceLog'
  | 'task'
  | 'foodSafetyRecord'
  | 'stepInventoryItem'
  | 'recipe'
  | 'furnitureBomItem'
  | 'setupItem'
  | 'guideStepLink'

export interface InventoryMergeChoices {
  [field: string]: { sourceId?: string } | undefined
}

export interface InventoryMergeFieldChoice {
  field: string
  sourceId: string
  value: unknown
  autoFilled: boolean
  changed: boolean
}

export interface InventoryMergeIssue {
  code: string
  message: string
  table?: InventoryMergeTable
  recordId?: string
}

export interface InventoryMergeOperations {
  /** updateMany by row ids (re-point FKs / target ids / columns). */
  repoints: { table: InventoryMergeTable; rowIds: string[]; data: Record<string, unknown> }[]
  /** single-row update (summed quantities, revive, fill blank fields). */
  updates: { table: InventoryMergeTable; rowId: string; data: Record<string, unknown> }[]
  /** deleteMany by row ids (deduped / colliding rows). */
  deletes: { table: InventoryMergeTable; rowIds: string[] }[]
}

export interface InventoryMergeReferenceCounts {
  byTable: Record<string, number>
  perDuplicate: Record<string, Record<string, number>>
}

export interface InventoryMergePlan {
  ok: boolean
  errors: string[]
  masterId: string
  duplicateIds: string[]
  masterPatch: Record<string, unknown>
  fieldChoices: InventoryMergeFieldChoice[]
  conflicts: InventoryMergeIssue[]
  warnings: InventoryMergeIssue[]
  hardBlocks: InventoryMergeIssue[]
  referenceCounts: InventoryMergeReferenceCounts
  operations: InventoryMergeOperations
  fingerprint: string
}

export interface PlanInventoryItemMergeInput {
  master?: InventoryMergeRecord | null
  duplicates?: InventoryMergeRecord[]
  choices?: InventoryMergeChoices | null
  references?: InventoryMergeReferences | null
}

// --- Table labels for reference counts / UI summaries

export const INVENTORY_MERGE_TABLE_LABELS: Record<string, { one: string; many: string }> = {
  inventoryItemBarcode: { one: 'barcode', many: 'barcodes' },
  itemStorageLocation: { one: 'storage location', many: 'storage locations' },
  menuItemInventoryItem: { one: 'menu product link', many: 'menu product links' },
  assetServiceSupplier: { one: 'service supplier', many: 'service suppliers' },
  elementInventoryItem: { one: 'floor plan placement', many: 'floor plan placements' },
  tableProfileItem: { one: 'legacy table BOM row', many: 'legacy table BOM rows' },
  stocktakeLineItem: { one: 'stocktake line', many: 'stocktake lines' },
  supplierItemCode: { one: 'supplier code', many: 'supplier codes' },
  menuItemServe: { one: 'serve', many: 'serves' },
  menuItemOptionChoice: { one: 'product option', many: 'product options' },
  menuMenuItem: { one: 'menu line', many: 'menu lines' },
  recipeLineItem: { one: 'recipe line', many: 'recipe lines' },
  purchaseOrderLine: { one: 'purchase order line', many: 'purchase order lines' },
  supplierInvoiceLine: { one: 'invoice line', many: 'invoice lines' },
  deliveryItem: { one: 'delivery record', many: 'delivery records' },
  supplierItemAlias: { one: 'supplier item name', many: 'supplier item names' },
  supplierPriceMovement: { one: 'price history entry', many: 'price history entries' },
  collectionPickupLine: { one: 'collection pickup line', many: 'collection pickup lines' },
  maintenanceLog: { one: 'maintenance log', many: 'maintenance logs' },
  task: { one: 'task', many: 'tasks' },
  foodSafetyRecord: { one: 'food safety record', many: 'food safety records' },
  stepInventoryItem: { one: 'training step link', many: 'training step links' },
  recipe: { one: 'stocked recipe', many: 'stocked recipes' },
  stockMovement: { one: 'stock movement', many: 'stock movements' },
  stockBalance: { one: 'stock balance', many: 'stock balances' },
  furnitureBomItem: { one: 'furniture BOM row', many: 'furniture BOM rows' },
  setupItem: { one: 'floor plan setup placement', many: 'floor plan setup placements' },
  inventoryItem: { one: 'linked chair item', many: 'linked chair items' },
  guideStepLink: { one: 'guide step link', many: 'guide step links' },
}

const REFERENCE_TABLE_ORDER: (keyof InventoryMergeReferences)[] = [
  'recipeLineItem',
  'menuItemInventoryItem',
  'menuItemServe',
  'menuItemOptionChoice',
  'menuMenuItem',
  'purchaseOrderLine',
  'supplierInvoiceLine',
  'deliveryItem',
  'supplierItemCode',
  'supplierItemAlias',
  'supplierPriceMovement',
  'stocktakeLineItem',
  'collectionPickupLine',
  'itemStorageLocation',
  'inventoryItemBarcode',
  'elementInventoryItem',
  'setupItem',
  'furnitureBomItem',
  'tableProfileItem',
  'stepInventoryItem',
  'maintenanceLog',
  'task',
  'foodSafetyRecord',
  'recipe',
  'stockMovement',
  'stockBalance',
  'inventoryItem',
  'guideStepLink',
]

const REFERENCE_ITEM_FIELDS: Record<string, string | string[]> = {
  inventoryItemBarcode: 'inventoryItemId',
  itemStorageLocation: 'inventoryItemId',
  menuItemInventoryItem: 'inventoryItemId',
  assetServiceSupplier: 'inventoryItemId',
  elementInventoryItem: 'itemId',
  tableProfileItem: 'inventoryItemId',
  stocktakeLineItem: 'itemId',
  supplierItemCode: 'inventoryItemId',
  menuItemServe: 'inventoryItemId',
  menuItemOptionChoice: 'inventoryItemId',
  menuMenuItem: 'inventoryItemId',
  recipeLineItem: 'inventoryItemId',
  purchaseOrderLine: 'inventoryItemId',
  supplierInvoiceLine: 'inventoryItemId',
  deliveryItem: 'inventoryItemId',
  supplierItemAlias: 'inventoryItemId',
  supplierPriceMovement: 'inventoryItemId',
  collectionPickupLine: 'inventoryItemId',
  maintenanceLog: 'inventoryItemId',
  task: 'linkedItemId',
  foodSafetyRecord: 'inventoryItemId',
  stepInventoryItem: 'itemId',
  recipe: 'stockItemId',
  stockMovement: 'inventoryItemId',
  stockBalance: 'inventoryItemId',
  furnitureBomItem: ['furnitureItemId', 'inventoryItemId'],
  setupItem: 'furnitureItemId',
  inventoryItem: 'chairItemId',
  guideStepLink: 'targetId',
}

/** Human summary of a per-duplicate reference count map, e.g. "2 recipe lines · 1 purchase order". */
export function summariseInventoryMergeReferences(counts: Record<string, number> | undefined): string {
  if (!counts) return ''
  const parts: string[] = []
  const seen = new Set<string>()
  for (const key of REFERENCE_TABLE_ORDER) {
    if (seen.has(key as string)) continue
    seen.add(key as string)
    const n = counts[key as string] ?? 0
    if (n <= 0) continue
    const label = INVENTORY_MERGE_TABLE_LABELS[key as string] ?? { one: key as string, many: `${key as string}s` }
    parts.push(`${n} ${n === 1 ? label.one : label.many}`)
  }
  for (const [key, n] of Object.entries(counts)) {
    if (seen.has(key) || n <= 0) continue
    const label = INVENTORY_MERGE_TABLE_LABELS[key] ?? { one: key, many: `${key}s` }
    parts.push(`${n} ${n === 1 ? label.one : label.many}`)
  }
  return parts.length ? `Used in ${parts.join(' · ')}` : 'Not used anywhere yet'
}

// --- Fingerprint

function dateString(value: string | Date | null | undefined): string {
  if (value == null) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

/** Stable fingerprint over each record's id + updatedAt (order-independent). */
export function inventoryMergeFingerprint(
  records: readonly { id: string; updatedAt?: string | Date | null }[],
): string {
  const parts = records
    .map((record) => `${record.id}:${dateString(record.updatedAt)}`)
    .sort()
  const text = parts.join('|')
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0
  }
  return `${hash.toString(16).padStart(8, '0')}-${text.length.toString(16)}`
}

// --- Value helpers

function isBlankValue(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

function normaliseDateValue(value: unknown): unknown {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return value
}

function normaliseFieldValue(spec: InventoryMergeFieldSpec, value: unknown): unknown {
  if (spec.kind === 'DATE') return normaliseDateValue(value)
  if (spec.kind === 'JSON') return value === undefined ? null : value
  return value
}

function stableNormalise(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(stableNormalise)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = stableNormalise((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a instanceof Date || b instanceof Date) return dateString(a as Date) === dateString(b as Date)
  if (typeof a === 'object' || typeof b === 'object') {
    try {
      return JSON.stringify(stableNormalise(a)) === JSON.stringify(stableNormalise(b))
    } catch {
      return false
    }
  }
  return false
}

function fieldValuesEqual(spec: InventoryMergeFieldSpec, a: unknown, b: unknown): boolean {
  const na = normaliseFieldValue(spec, a)
  const nb = normaliseFieldValue(spec, b)
  if (isBlankValue(na) && isBlankValue(nb)) return true
  return valuesEqual(na, nb)
}

function toFiniteNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function isDeleted(value: unknown): boolean {
  return value !== null && value !== undefined
}

// --- Planner

function emptyOperations(): InventoryMergeOperations {
  return { repoints: [], updates: [], deletes: [] }
}

function emptyCounts(duplicateIds: string[]): InventoryMergeReferenceCounts {
  const perDuplicate: Record<string, Record<string, number>> = {}
  for (const id of duplicateIds) perDuplicate[id] = {}
  return { byTable: {}, perDuplicate }
}

function computeReferenceCounts(
  references: InventoryMergeReferences | null | undefined,
  duplicateIds: string[],
): InventoryMergeReferenceCounts {
  const counts = emptyCounts(duplicateIds)
  if (!references) return counts
  const duplicateSet = new Set(duplicateIds)
  for (const key of Object.keys(REFERENCE_ITEM_FIELDS) as (keyof InventoryMergeReferences)[]) {
    const rows = (references[key] ?? []) as unknown as Record<string, unknown>[]
    const field = REFERENCE_ITEM_FIELDS[key as string]
    for (const row of rows) {
      const fields = Array.isArray(field) ? field : [field]
      const hit = new Set<string>()
      for (const f of fields) {
        const value = row[f]
        if (typeof value === 'string' && duplicateSet.has(value)) hit.add(value)
      }
      for (const duplicateId of hit) {
        counts.perDuplicate[duplicateId] = counts.perDuplicate[duplicateId] ?? {}
        counts.perDuplicate[duplicateId][key as string] =
          (counts.perDuplicate[duplicateId][key as string] ?? 0) + 1
        counts.byTable[key as string] = (counts.byTable[key as string] ?? 0) + 1
      }
    }
  }
  return counts
}

export function planInventoryItemMerge(input: PlanInventoryItemMergeInput): InventoryMergePlan {
  const errors: string[] = []
  const master = input.master ?? null
  const duplicates = Array.isArray(input.duplicates) ? input.duplicates : []
  const allRecords = master ? [master, ...duplicates] : [...duplicates]
  const duplicateIds = duplicates.map((item) => item.id)
  const duplicateIdSet = new Set(duplicateIds)
  const masterId = master?.id ?? ''
  const mergedIds = new Set<string>(master ? [master.id, ...duplicateIds] : duplicateIds)

  if (!master) errors.push('MASTER ITEM IS REQUIRED')
  if (duplicates.length === 0) errors.push('AT LEAST ONE DUPLICATE IS REQUIRED')
  if (master) {
    if (duplicateIdSet.has(master.id)) errors.push('CANNOT MERGE AN ITEM INTO ITSELF')
    if (duplicateIdSet.size !== duplicateIds.length) errors.push('DUPLICATE ITEMS MUST BE UNIQUE')
    if (master.deletedAt != null || duplicates.some((item) => item.deletedAt != null)) {
      errors.push('DELETED ITEMS CANNOT BE MERGED')
    }
    if (duplicates.some((item) => item.venueId !== master.venueId)) {
      errors.push('ITEMS ARE FROM DIFFERENT VENUES')
    }
  }

  const fieldChoices: InventoryMergeFieldChoice[] = []
  const masterPatch: Record<string, unknown> = {}
  const conflicts: InventoryMergeIssue[] = []
  const warnings: InventoryMergeIssue[] = []
  const hardBlocks: InventoryMergeIssue[] = []

  if (master) {
    const choices = input.choices && typeof input.choices === 'object' ? input.choices : {}
    const knownFields = new Set(INVENTORY_MERGE_FIELD_KEYS)
    const immutableSet = new Set<string>(INVENTORY_MERGE_IMMUTABLE_FIELDS)
    const allowedSources = new Set(mergedIds)

    // Validate every supplied choice, including unknown / immutable keys.
    for (const [key, choice] of Object.entries(choices)) {
      if (immutableSet.has(key) || key === 'venueId') {
        errors.push(`FIELD ${key.toUpperCase()} IS READ-ONLY AND CANNOT BE CHANGED`)
        continue
      }
      if (!knownFields.has(key)) {
        errors.push(`UNKNOWN FIELD: ${key}`)
        continue
      }
      const spec = INVENTORY_MERGE_FIELD_BY_KEY[key]!
      if (!choice || typeof choice !== 'object' || typeof choice.sourceId !== 'string' || !choice.sourceId.trim()) {
        errors.push(`INVALID CHOICE FOR ${spec.label}`)
        continue
      }
      const sourceId = choice.sourceId.trim()
      if (sourceId === INVENTORY_MERGE_SUM_SOURCE) {
        if (spec.defaultRule !== 'SUM') {
          errors.push(`CHOICE FOR ${spec.label} POINTS AT AN ITEM OUTSIDE THIS MERGE`)
        }
        continue
      }
      if (!allowedSources.has(sourceId)) {
        errors.push(`CHOICE FOR ${spec.label} POINTS AT AN ITEM OUTSIDE THIS MERGE`)
      }
    }

    const sumValue = allRecords.reduce((sum, record) => sum + toFiniteNumber(record.totalQty), 0)

    for (const spec of INVENTORY_MERGE_FIELDS) {
      const masterRaw = master[spec.key]
      const rawChoice = choices[spec.key]
      const choiceSourceId =
        rawChoice && typeof rawChoice === 'object' && typeof rawChoice.sourceId === 'string'
          ? rawChoice.sourceId.trim()
          : ''
      const choiceValid =
        choiceSourceId !== '' &&
        (allowedSources.has(choiceSourceId) ||
          (spec.defaultRule === 'SUM' && choiceSourceId === INVENTORY_MERGE_SUM_SOURCE))

      let sourceId = master.id
      let chosenRaw: unknown = masterRaw
      let autoFilled = false

      if (spec.defaultRule === 'SUM') {
        sourceId = INVENTORY_MERGE_SUM_SOURCE
        chosenRaw = sumValue
        if (choiceValid) {
          if (choiceSourceId === INVENTORY_MERGE_SUM_SOURCE) {
            sourceId = INVENTORY_MERGE_SUM_SOURCE
            chosenRaw = sumValue
          } else {
            const source = allRecords.find((record) => record.id === choiceSourceId)!
            sourceId = source.id
            chosenRaw = source[spec.key]
          }
        }
      } else if (choiceValid) {
        const source = allRecords.find((record) => record.id === choiceSourceId)!
        sourceId = source.id
        chosenRaw = source[spec.key]
      } else if (!isBlankValue(masterRaw)) {
        sourceId = master.id
        chosenRaw = masterRaw
      } else {
        const filler = duplicates.find((item) => !isBlankValue(item[spec.key]))
        if (filler) {
          sourceId = filler.id
          chosenRaw = filler[spec.key]
          autoFilled = true
        }
      }

      const value = normaliseFieldValue(spec, chosenRaw)
      const changed = !fieldValuesEqual(spec, value, masterRaw)
      fieldChoices.push({ field: spec.key, sourceId, value, autoFilled, changed })
      if (changed) masterPatch[spec.key] = value
    }

    // Self-chair guard: if the resulting master would seat itself (or point at
    // a merged-away item), clear the link and report it.
    const chairChoice = fieldChoices.find((choice) => choice.field === 'chairItemId')
    if (chairChoice && typeof chairChoice.value === 'string' && mergedIds.has(chairChoice.value)) {
      const spec = INVENTORY_MERGE_FIELD_BY_KEY.chairItemId!
      chairChoice.value = null
      chairChoice.autoFilled = false
      chairChoice.changed = !fieldValuesEqual(spec, null, master.chairItemId)
      if (chairChoice.changed) masterPatch.chairItemId = null
      else delete masterPatch.chairItemId
      conflicts.push({
        code: 'SELF_CHAIR_REFERENCE',
        message: 'THE MASTER CHAIR LINK POINTED AT A MERGED ITEM — LINK CLEARED',
        table: 'inventoryItem',
      })
    }

    const totalChoice = fieldChoices.find((choice) => choice.field === 'totalQty')
    if (totalChoice && toFiniteNumber(totalChoice.value) < 0) {
      hardBlocks.push({
        code: 'NEGATIVE_TOTAL_QTY',
        message: 'TOTAL QTY CANNOT BE NEGATIVE',
        table: 'inventoryItem',
      })
    }

    if (errors.length > 0) {
      return {
        ok: false,
        errors,
        masterId,
        duplicateIds,
        masterPatch,
        fieldChoices,
        conflicts,
        warnings,
        hardBlocks,
        referenceCounts: emptyCounts(duplicateIds),
        operations: emptyOperations(),
        fingerprint: inventoryMergeFingerprint(allRecords),
      }
    }

    const references = input.references ?? {}
    const operations = emptyOperations()
    const duplicateOrder = new Map(duplicateIds.map((id, index) => [id, index]))
    const byDuplicateOrder = (aId: string, bId: string) => {
      const diff = (duplicateOrder.get(aId) ?? 1_000) - (duplicateOrder.get(bId) ?? 1_000)
      return diff !== 0 ? diff : aId.localeCompare(bId)
    }
    const orderedLoserRows = <T extends MergeRowId & { inventoryItemId?: string; itemId?: string }>(
      rows: T[],
      field: 'inventoryItemId' | 'itemId' = 'inventoryItemId',
    ) => {
      const losers = rows.filter((row) => duplicateIdSet.has(String((row as Record<string, unknown>)[field])))
      return losers.sort((a, b) => {
        const aId = String((a as Record<string, unknown>)[field])
        const bId = String((b as Record<string, unknown>)[field])
        return byDuplicateOrder(aId, bId) || a.id.localeCompare(b.id)
      })
    }

    const pushDelete = (table: InventoryMergeTable, rowIds: string[]) => {
      if (rowIds.length > 0) operations.deletes.push({ table, rowIds })
    }
    const pushRepoint = (table: InventoryMergeTable, rowIds: string[], data: Record<string, unknown>) => {
      if (rowIds.length > 0) operations.repoints.push({ table, rowIds, data })
    }
    const pushUpdate = (table: InventoryMergeTable, rowId: string, data: Record<string, unknown>) => {
      if (Object.keys(data).length > 0) operations.updates.push({ table, rowId, data })
    }

    // --- Stock ledger hard block (dormant until #116)
    const stockMovements = (references.stockMovement ?? []).filter((row) => mergedIds.has(row.inventoryItemId))
    const stockBalances = (references.stockBalance ?? []).filter((row) => mergedIds.has(row.inventoryItemId))
    if (stockMovements.length > 0 || stockBalances.length > 0) {
      hardBlocks.push({
        code: 'STOCK_LEDGER',
        message: 'STOCK LEDGER ROWS EXIST FOR THESE ITEMS — MERGING IS BLOCKED',
        table: 'stockMovement',
      })
    }

    // --- Stocked recipe 1:1 (Recipe.stockItemId @unique)
    const stockRecipes = (references.recipe ?? []).filter((row) => mergedIds.has(row.stockItemId))
    if (stockRecipes.length > 1) {
      hardBlocks.push({
        code: 'STOCKED_RECIPE',
        message: 'BOTH ITEMS ARE STOCKED RECIPE ITEMS — UNSTOCK ONE FIRST.',
        table: 'recipe',
      })
    } else if (stockRecipes.length === 1 && stockRecipes[0]!.stockItemId !== master.id) {
      pushUpdate('recipe', stockRecipes[0]!.id, { stockItemId: master.id })
      conflicts.push({
        code: 'STOCKED_RECIPE_TRANSFERRED',
        message: 'STOCKED RECIPE MOVED TO THE MASTER ITEM',
        table: 'recipe',
      })
    }

    // --- Barcodes: live codes on duplicates union onto the master; soft-deleted stay.
    const liveBarcodeLosers = orderedLoserRows(references.inventoryItemBarcode ?? []).filter(
      (row) => !isDeleted(row.deletedAt),
    )
    pushRepoint(
      'inventoryItemBarcode',
      liveBarcodeLosers.map((row) => row.id),
      { inventoryItemId: master.id },
    )

    // --- ItemStorageLocation [inventoryItemId, sectionId]
    {
      const masterBySection = new Map<string, ItemStorageLocationMergeRow>()
      for (const row of references.itemStorageLocation ?? []) {
        if (row.inventoryItemId === master.id && !masterBySection.has(row.sectionId)) {
          masterBySection.set(row.sectionId, { ...row })
        }
      }
      const losers = orderedLoserRows(references.itemStorageLocation ?? []).filter(
        (row) => !isDeleted(row.deletedAt),
      )
      for (const row of losers) {
        const existing = masterBySection.get(row.sectionId)
        if (!existing) {
          pushRepoint('itemStorageLocation', [row.id], { inventoryItemId: master.id })
          masterBySection.set(row.sectionId, { ...row, inventoryItemId: master.id })
          continue
        }
        const fill: Record<string, unknown> = {}
        if (isDeleted(existing.deletedAt)) fill.deletedAt = null
        if (existing.qty == null && row.qty != null) fill.qty = row.qty
        if (!existing.notes?.trim() && row.notes?.trim()) fill.notes = row.notes
        pushUpdate('itemStorageLocation', existing.id, fill)
        pushDelete('itemStorageLocation', [row.id])
        conflicts.push({
          code: 'STORAGE_LOCATION_DEDUPED',
          message: 'DUPLICATE STORAGE LOCATION FOR THE SAME SECTION DROPPED',
          table: 'itemStorageLocation',
        })
        existing.deletedAt = null
        if (existing.qty == null && row.qty != null) existing.qty = row.qty
        if (!existing.notes?.trim() && row.notes?.trim()) existing.notes = row.notes
      }
    }

    // --- MenuItemInventoryItem [menuItemId, inventoryItemId] (soft-deletable)
    {
      const masterByMenu = new Map<string, MenuItemInventoryItemMergeRow>()
      for (const row of references.menuItemInventoryItem ?? []) {
        if (row.inventoryItemId === master.id && !masterByMenu.has(row.menuItemId)) {
          masterByMenu.set(row.menuItemId, { ...row })
        }
      }
      const losers = orderedLoserRows(references.menuItemInventoryItem ?? []).filter(
        (row) => !isDeleted(row.deletedAt),
      )
      for (const row of losers) {
        const existing = masterByMenu.get(row.menuItemId)
        if (!existing) {
          pushRepoint('menuItemInventoryItem', [row.id], { inventoryItemId: master.id })
          masterByMenu.set(row.menuItemId, { ...row, inventoryItemId: master.id })
          continue
        }
        const fill: Record<string, unknown> = {}
        if (isDeleted(existing.deletedAt)) fill.deletedAt = null
        if (existing.qty == null && row.qty != null) fill.qty = row.qty
        if (!existing.note?.trim() && row.note?.trim()) fill.note = row.note
        if (!existing.qtyBasis?.trim() && row.qtyBasis?.trim()) fill.qtyBasis = row.qtyBasis
        pushUpdate('menuItemInventoryItem', existing.id, fill)
        pushDelete('menuItemInventoryItem', [row.id])
        conflicts.push({
          code: 'PRODUCT_LINK_DEDUPED',
          message: 'DUPLICATE MENU PRODUCT LINK FOR THE SAME PRODUCT DROPPED',
          table: 'menuItemInventoryItem',
        })
        existing.deletedAt = null
        if (existing.qty == null && row.qty != null) existing.qty = row.qty
        if (!existing.note?.trim() && row.note?.trim()) existing.note = row.note
        if (!existing.qtyBasis?.trim() && row.qtyBasis?.trim()) existing.qtyBasis = row.qtyBasis
      }
    }

    // --- AssetServiceSupplier [inventoryItemId, supplierId]
    {
      const masterBySupplier = new Map<string, AssetServiceSupplierMergeRow>()
      for (const row of references.assetServiceSupplier ?? []) {
        if (row.inventoryItemId === master.id && !masterBySupplier.has(row.supplierId)) {
          masterBySupplier.set(row.supplierId, { ...row })
        }
      }
      for (const row of orderedLoserRows(references.assetServiceSupplier ?? [])) {
        if (masterBySupplier.has(row.supplierId)) {
          pushDelete('assetServiceSupplier', [row.id])
          conflicts.push({
            code: 'SERVICE_SUPPLIER_DEDUPED',
            message: 'DUPLICATE SERVICE SUPPLIER FOR THE SAME SUPPLIER DROPPED',
            table: 'assetServiceSupplier',
          })
        } else {
          pushRepoint('assetServiceSupplier', [row.id], { inventoryItemId: master.id })
          masterBySupplier.set(row.supplierId, { ...row, inventoryItemId: master.id })
        }
      }
    }

    // --- ElementInventoryItem [elementId, itemId]
    {
      const masterByElement = new Set(
        (references.elementInventoryItem ?? [])
          .filter((row) => row.itemId === master.id)
          .map((row) => row.elementId),
      )
      for (const row of orderedLoserRows(references.elementInventoryItem ?? [], 'itemId')) {
        if (masterByElement.has(row.elementId)) {
          pushDelete('elementInventoryItem', [row.id])
          conflicts.push({
            code: 'FLOOR_PLAN_ELEMENT_DEDUPED',
            message: 'DUPLICATE FLOOR PLAN PLACEMENT FOR THE SAME ELEMENT DROPPED',
            table: 'elementInventoryItem',
          })
        } else {
          pushRepoint('elementInventoryItem', [row.id], { itemId: master.id })
          masterByElement.add(row.elementId)
        }
      }
    }

    // --- TableProfileItem [tableProfileId, inventoryItemId] (legacy)
    {
      const masterByProfile = new Set(
        (references.tableProfileItem ?? [])
          .filter((row) => row.inventoryItemId === master.id)
          .map((row) => row.tableProfileId),
      )
      for (const row of orderedLoserRows(references.tableProfileItem ?? [])) {
        if (masterByProfile.has(row.tableProfileId)) {
          pushDelete('tableProfileItem', [row.id])
          conflicts.push({
            code: 'LEGACY_TABLE_BOM_DEDUPED',
            message: 'DUPLICATE LEGACY TABLE BOM ROW DROPPED',
            table: 'tableProfileItem',
          })
        } else {
          pushRepoint('tableProfileItem', [row.id], { inventoryItemId: master.id })
          masterByProfile.add(row.tableProfileId)
        }
      }
    }

    // --- StocktakeLineItem [recordId, itemId]: sum counted + expected, recompute variance
    {
      const allRows = references.stocktakeLineItem ?? []
      const losers = orderedLoserRows(allRows, 'itemId')
      const byRecord = new Map<string, StocktakeLineItemMergeRow[]>()
      for (const row of losers) {
        const list = byRecord.get(row.recordId) ?? []
        list.push(row)
        byRecord.set(row.recordId, list)
      }
      for (const [recordId, rows] of byRecord) {
        const masterRow = allRows.find((row) => row.itemId === master.id && row.recordId === recordId)
        const countedSum = rows.reduce((sum, row) => sum + toFiniteNumber(row.countedQuantity), 0)
        const expectedSum = rows.reduce((sum, row) => sum + toFiniteNumber(row.expectedQuantity), 0)
        if (masterRow) {
          const counted = toFiniteNumber(masterRow.countedQuantity) + countedSum
          const expected = toFiniteNumber(masterRow.expectedQuantity) + expectedSum
          pushUpdate('stocktakeLineItem', masterRow.id, {
            countedQuantity: counted,
            expectedQuantity: expected,
            variance: counted - expected,
          })
          pushDelete(
            'stocktakeLineItem',
            rows.map((row) => row.id),
          )
          conflicts.push({
            code: 'STOCKTAKE_LINE_SUMMED',
            message: 'STOCKTAKE LINE QUANTITIES SUMMED INTO THE MASTER LINE',
            table: 'stocktakeLineItem',
          })
        } else {
          const survivor = rows[0]!
          const others = rows.slice(1)
          const counted = rows.reduce((sum, row) => sum + toFiniteNumber(row.countedQuantity), 0)
          const expected = rows.reduce((sum, row) => sum + toFiniteNumber(row.expectedQuantity), 0)
          pushRepoint('stocktakeLineItem', [survivor.id], { itemId: master.id })
          pushUpdate('stocktakeLineItem', survivor.id, {
            countedQuantity: counted,
            expectedQuantity: expected,
            variance: counted - expected,
          })
          pushDelete(
            'stocktakeLineItem',
            others.map((row) => row.id),
          )
          if (others.length > 0) {
            conflicts.push({
              code: 'STOCKTAKE_LINE_SUMMED',
              message: 'STOCKTAKE LINE QUANTITIES SUMMED INTO THE MASTER LINE',
              table: 'stocktakeLineItem',
            })
          }
        }
      }
    }

    // --- SupplierItemCode [supplierId, inventoryItemId]: prefer the single preferred row
    {
      const allRows = references.supplierItemCode ?? []
      const losers = orderedLoserRows(allRows).filter((row) => !isDeleted(row.deletedAt))
      const bySupplier = new Map<string, SupplierItemCodeMergeRow[]>()
      for (const row of losers) {
        const list = bySupplier.get(row.supplierId) ?? []
        list.push(row)
        bySupplier.set(row.supplierId, list)
      }
      for (const [supplierId, rows] of bySupplier) {
        const masterRow = allRows.find(
          (row) => row.inventoryItemId === master.id && row.supplierId === supplierId,
        )
        const masterIsLive = masterRow && !isDeleted(masterRow.deletedAt) ? masterRow : null
        const candidates = [...(masterIsLive ? [masterIsLive] : []), ...rows]
        const preferred = candidates.filter((row) => row.isPreferred === true)
        let winner: SupplierItemCodeMergeRow
        if (preferred.length === 1) winner = preferred[0]!
        else if (masterIsLive) winner = masterIsLive
        else winner = rows[0]!
        const winnerIsMaster = winner.id === masterRow?.id
        if (!winnerIsMaster) {
          // Clear the hidden master row first so the loser can take the unique key.
          if (masterRow) pushDelete('supplierItemCode', [masterRow.id])
          pushRepoint('supplierItemCode', [winner.id], { inventoryItemId: master.id })
        }
        const dropIds = rows.filter((row) => row.id !== winner.id).map((row) => row.id)
        pushDelete('supplierItemCode', dropIds)
        if (!winnerIsMaster || dropIds.length > 0) {
          conflicts.push({
            code: 'SUPPLIER_CODE_DEDUPED',
            message: 'DUPLICATE SUPPLIER CODE FOR THE SAME SUPPLIER DEDUPED',
            table: 'supplierItemCode',
          })
        }
      }
    }

    // --- MenuItemServe: re-point + warning when a product ends up with 2+ serves
    {
      const allRows = references.menuItemServe ?? []
      const losers = allRows.filter((row) => duplicateIdSet.has(row.inventoryItemId))
      pushRepoint(
        'menuItemServe',
        losers.map((row) => row.id),
        { inventoryItemId: master.id },
      )
      if (losers.length > 0) {
        const movedLiveMenus = new Set(
          losers.filter((row) => !isDeleted(row.deletedAt)).map((row) => row.menuItemId),
        )
        const liveByMenu = new Map<string, number>()
        for (const row of allRows) {
          if (isDeleted(row.deletedAt)) continue
          if (row.inventoryItemId !== master.id && !duplicateIdSet.has(row.inventoryItemId)) continue
          liveByMenu.set(row.menuItemId, (liveByMenu.get(row.menuItemId) ?? 0) + 1)
        }
        for (const [menuItemId, count] of liveByMenu) {
          if (count >= 2 && movedLiveMenus.has(menuItemId)) {
            warnings.push({
              code: 'DUPLICATE_SERVES',
              message: `A MENU PRODUCT NOW HAS ${count} SERVES FOR THE MERGED ITEM — REVIEW THEM`,
              table: 'menuItemServe',
              recordId: menuItemId,
            })
          }
        }
      }
    }

    // --- MenuItemOptionChoice: plain re-point
    {
      const losers = (references.menuItemOptionChoice ?? []).filter((row) =>
        duplicateIdSet.has(row.inventoryItemId),
      )
      pushRepoint(
        'menuItemOptionChoice',
        losers.map((row) => row.id),
        { inventoryItemId: master.id },
      )
    }

    // --- MenuMenuItem [menuId, inventoryItemId]: keep master's line, drop duplicate
    {
      const allRows = references.menuMenuItem ?? []
      const masterMenus = new Set(
        allRows.filter((row) => row.inventoryItemId === master.id).map((row) => row.menuId),
      )
      for (const row of orderedLoserRows(allRows)) {
        if (masterMenus.has(row.menuId)) {
          pushDelete('menuMenuItem', [row.id])
          conflicts.push({
            code: 'MENU_LINE_DEDUPED',
            message: 'DUPLICATE MENU STOCK LINE FOR THE SAME MENU DROPPED',
            table: 'menuMenuItem',
          })
        } else {
          pushRepoint('menuMenuItem', [row.id], { inventoryItemId: master.id })
          masterMenus.add(row.menuId)
        }
      }
    }

    // --- RecipeLineItem: plain re-point + warning when a recipe gets duplicate lines
    {
      const allRows = references.recipeLineItem ?? []
      const losers = allRows.filter((row) => duplicateIdSet.has(row.inventoryItemId))
      pushRepoint(
        'recipeLineItem',
        losers.map((row) => row.id),
        { inventoryItemId: master.id },
      )
      if (losers.length > 0) {
        const movedRecipes = new Set(losers.map((row) => row.recipeId))
        const linesPerRecipe = new Map<string, number>()
        for (const row of allRows) {
          if (row.inventoryItemId !== master.id && !duplicateIdSet.has(row.inventoryItemId)) continue
          linesPerRecipe.set(row.recipeId, (linesPerRecipe.get(row.recipeId) ?? 0) + 1)
        }
        for (const [recipeId, count] of linesPerRecipe) {
          if (count >= 2 && movedRecipes.has(recipeId)) {
            warnings.push({
              code: 'DUPLICATE_RECIPE_LINES',
              message: `A RECIPE NOW HAS ${count} LINES FOR THE MERGED ITEM — COMBINE THEM MANUALLY`,
              table: 'recipeLineItem',
              recordId: recipeId,
            })
          }
        }
      }
    }

    // --- Plain re-point tables
    const simpleRepoint = (
      table: InventoryMergeTable,
      key: keyof InventoryMergeReferences,
      field: string,
      data: Record<string, unknown>,
      getItemId: (row: Record<string, unknown>) => unknown = (row) => row.inventoryItemId,
    ) => {
      const rows = ((key === 'inventoryItem' ? [] : references[key] ?? []) as unknown as Record<string, unknown>[])
      const losers = rows.filter((row) => duplicateIdSet.has(String(getItemId(row))))
      pushRepoint(
        table,
        losers.map((row) => String(row.id)),
        data,
      )
    }
    simpleRepoint('purchaseOrderLine', 'purchaseOrderLine', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('supplierInvoiceLine', 'supplierInvoiceLine', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('deliveryItem', 'deliveryItem', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('supplierItemAlias', 'supplierItemAlias', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('supplierPriceMovement', 'supplierPriceMovement', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('maintenanceLog', 'maintenanceLog', 'inventoryItemId', { inventoryItemId: master.id })
    simpleRepoint('foodSafetyRecord', 'foodSafetyRecord', 'inventoryItemId', { inventoryItemId: master.id })
    {
      const taskLosers = (references.task ?? []).filter((row) => duplicateIdSet.has(row.linkedItemId))
      pushRepoint(
        'task',
        taskLosers.map((row) => row.id),
        { linkedItemId: master.id },
      )
    }

    // --- CollectionPickupLine [pickupId, inventoryItemId]: sum qty
    {
      const allRows = references.collectionPickupLine ?? []
      const losers = orderedLoserRows(allRows)
      const byPickup = new Map<string, CollectionPickupLineMergeRow[]>()
      for (const row of losers) {
        const list = byPickup.get(row.pickupId) ?? []
        list.push(row)
        byPickup.set(row.pickupId, list)
      }
      for (const [pickupId, rows] of byPickup) {
        const masterRow = allRows.find(
          (row) => row.inventoryItemId === master.id && row.pickupId === pickupId,
        )
        const qtySum = rows.reduce((sum, row) => sum + toFiniteNumber(row.qty), 0)
        if (masterRow) {
          pushUpdate('collectionPickupLine', masterRow.id, {
            qty: toFiniteNumber(masterRow.qty) + qtySum,
          })
          pushDelete(
            'collectionPickupLine',
            rows.map((row) => row.id),
          )
          conflicts.push({
            code: 'COLLECTION_LINE_SUMMED',
            message: 'COLLECTION PICKUP LINE QUANTITIES SUMMED INTO THE MASTER LINE',
            table: 'collectionPickupLine',
          })
        } else {
          const survivor = rows[0]!
          const others = rows.slice(1)
          const total = rows.reduce((sum, row) => sum + toFiniteNumber(row.qty), 0)
          pushRepoint('collectionPickupLine', [survivor.id], { inventoryItemId: master.id })
          if (others.length > 0) {
            pushUpdate('collectionPickupLine', survivor.id, { qty: total })
            pushDelete(
              'collectionPickupLine',
              others.map((row) => row.id),
            )
            conflicts.push({
              code: 'COLLECTION_LINE_SUMMED',
              message: 'COLLECTION PICKUP LINE QUANTITIES SUMMED INTO THE MASTER LINE',
              table: 'collectionPickupLine',
            })
          }
        }
      }
    }

    // --- StepInventoryItem [stepId, itemId] (legacy training)
    {
      const masterSteps = new Set(
        (references.stepInventoryItem ?? [])
          .filter((row) => row.itemId === master.id)
          .map((row) => row.stepId),
      )
      for (const row of orderedLoserRows(references.stepInventoryItem ?? [], 'itemId')) {
        if (masterSteps.has(row.stepId)) {
          pushDelete('stepInventoryItem', [row.id])
          conflicts.push({
            code: 'TRAINING_STEP_LINK_DEDUPED',
            message: 'DUPLICATE TRAINING STEP TOOL LINK DROPPED',
            table: 'stepInventoryItem',
          })
        } else {
          pushRepoint('stepInventoryItem', [row.id], { itemId: master.id })
          masterSteps.add(row.stepId)
        }
      }
    }

    // --- FurnitureBomItem: map both columns, dedupe pairs, drop self-BOM
    {
      const allRows = references.furnitureBomItem ?? []
      const mapId = (id: string) => (mergedIds.has(id) ? master.id : id)
      const involved = allRows.filter(
        (row) => mergedIds.has(row.furnitureItemId) || mergedIds.has(row.inventoryItemId),
      )
      const groups = new Map<string, { rows: FurnitureBomItemMergeRow[]; pair: { furnitureItemId: string; inventoryItemId: string } }>()
      for (const row of involved) {
        const pair = { furnitureItemId: mapId(row.furnitureItemId), inventoryItemId: mapId(row.inventoryItemId) }
        const changed = pair.furnitureItemId !== row.furnitureItemId || pair.inventoryItemId !== row.inventoryItemId
        if (pair.furnitureItemId === pair.inventoryItemId) {
          if (changed) {
            pushDelete('furnitureBomItem', [row.id])
            conflicts.push({
              code: 'FURNITURE_BOM_SELF',
              message: 'A FURNITURE BOM ROW WOULD BECOME SELF-REFERENCING — DROPPED',
              table: 'furnitureBomItem',
            })
          }
          continue
        }
        const key = `${pair.furnitureItemId}|${pair.inventoryItemId}`
        const group = groups.get(key) ?? { rows: [], pair }
        group.rows.push(row)
        groups.set(key, group)
      }
      for (const { rows, pair } of groups.values()) {
        const sorted = [...rows].sort((a, b) => {
          const aExact = a.furnitureItemId === pair.furnitureItemId && a.inventoryItemId === pair.inventoryItemId
          const bExact = b.furnitureItemId === pair.furnitureItemId && b.inventoryItemId === pair.inventoryItemId
          if (aExact !== bExact) return aExact ? -1 : 1
          return a.id.localeCompare(b.id)
        })
        const survivor = sorted[0]!
        const dropIds = sorted.slice(1).map((row) => row.id)
        if (dropIds.length > 0) {
          pushDelete('furnitureBomItem', dropIds)
          conflicts.push({
            code: 'FURNITURE_BOM_DEDUPED',
            message: 'DUPLICATE FURNITURE BOM ROW DROPPED',
            table: 'furnitureBomItem',
          })
        }
        const data: Record<string, unknown> = {}
        if (survivor.furnitureItemId !== pair.furnitureItemId) data.furnitureItemId = pair.furnitureItemId
        if (survivor.inventoryItemId !== pair.inventoryItemId) data.inventoryItemId = pair.inventoryItemId
        if (Object.keys(data).length > 0) {
          pushRepoint('furnitureBomItem', [survivor.id], data)
        }
      }
    }

    // --- SetupItem.furnitureItemId
    {
      const losers = (references.setupItem ?? []).filter((row) => duplicateIdSet.has(row.furnitureItemId))
      pushRepoint(
        'setupItem',
        losers.map((row) => row.id),
        { furnitureItemId: master.id },
      )
    }

    // --- InventoryItem.chairItemId (self): re-point other items; master self handled above
    {
      const refs = (references.inventoryItem ?? []).filter((row) => mergedIds.has(row.id) || (row.chairItemId != null && duplicateIdSet.has(row.chairItemId)))
      const others = refs.filter(
        (row) => row.id !== master.id && !duplicateIdSet.has(row.id) && row.chairItemId != null && duplicateIdSet.has(row.chairItemId),
      )
      pushRepoint(
        'inventoryItem',
        others.map((row) => row.id),
        { chairItemId: master.id },
      )
    }

    // --- GuideStepLink (kind ITEM, polymorphic): re-point + dedupe same step
    {
      const allRows = (references.guideStepLink ?? []).filter(
        (row) => row.kind === 'ITEM' && mergedIds.has(row.targetId),
      )
      const byStep = new Map<string, { masterRows: GuideStepLinkMergeRow[]; loserRows: GuideStepLinkMergeRow[] }>()
      for (const row of allRows) {
        const entry = byStep.get(row.stepId) ?? { masterRows: [], loserRows: [] }
        if (row.targetId === master.id) entry.masterRows.push(row)
        else entry.loserRows.push(row)
        byStep.set(row.stepId, entry)
      }
      for (const entry of byStep.values()) {
        if (entry.masterRows.length > 0) {
          if (entry.loserRows.length > 0) {
            pushDelete(
              'guideStepLink',
              entry.loserRows.map((row) => row.id),
            )
            conflicts.push({
              code: 'GUIDE_LINK_DEDUPED',
              message: 'DUPLICATE GUIDE STEP LINK FOR THE SAME STEP DROPPED',
              table: 'guideStepLink',
            })
          }
          continue
        }
        const sorted = [...entry.loserRows].sort((a, b) => a.id.localeCompare(b.id))
        const survivor = sorted[0]
        if (!survivor) continue
        pushRepoint('guideStepLink', [survivor.id], { targetId: master.id })
        const dropIds = sorted.slice(1).map((row) => row.id)
        if (dropIds.length > 0) {
          pushDelete('guideStepLink', dropIds)
          conflicts.push({
            code: 'GUIDE_LINK_DEDUPED',
            message: 'DUPLICATE GUIDE STEP LINK FOR THE SAME STEP DROPPED',
            table: 'guideStepLink',
          })
        }
      }
    }

    return {
      ok: true,
      errors: [],
      masterId,
      duplicateIds,
      masterPatch,
      fieldChoices,
      conflicts,
      warnings,
      hardBlocks,
      referenceCounts: computeReferenceCounts(references, duplicateIds),
      operations,
      fingerprint: inventoryMergeFingerprint(allRecords),
    }
  }

  return {
    ok: false,
    errors,
    masterId,
    duplicateIds,
    masterPatch,
    fieldChoices,
    conflicts,
    warnings,
    hardBlocks,
    referenceCounts: emptyCounts(duplicateIds),
    operations: emptyOperations(),
    fingerprint: inventoryMergeFingerprint(allRecords),
  }
}
