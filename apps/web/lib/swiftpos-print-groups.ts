// SwiftPOS print-group details and import planning (#630). Pure (no DB, no
// network) so parsers and the copy plan are unit-testable.
//
// SwiftDOSnet contract §5.12 `GET /api/print-groups` returns:
//   {
//     printGroups: [{ printGroupNumber, printGroupName,
//                     categories: [{ categoryNumber, categoryName }] }],
//     printerMapping: { available: false, note }
//   }
// Old builds may 404 `/api/print-groups`; the fallback reads `/api/lookups`
// `printGroups` + `/api/product-filters` and derives the category mapping from
// `/api/products` rows (`printGroup` + `category`/`stockCategory`). Everything
// is parsed tolerantly (camel/Pascal, unknown fields ignored) and a malformed
// payload is never treated as a non-empty list. Printer mapping is unavailable
// in v1 — printer ↔ print-group assignments are managed locally in HOSPO.

import { normaliseDocketPrintGroupCategoryKey } from '@/lib/docket-print-groups'

export const SWIFTPOS_PRINTER_MAPPING_UNAVAILABLE_NOTE =
  'SwiftPOS does not expose a reliable print-group to kitchen-printer mapping; manage printer assignments locally.'
export const SWIFTPOS_PRINT_GROUP_NAME_MAX = 80
export const SWIFTPOS_PRINTER_NAME_MAX = 80
export const SWIFTPOS_PRINT_GROUP_NUMBER_MAX = 32767
export const SWIFTPOS_PRINT_GROUP_CATEGORY_LABEL_MAX = 120

export type ParsedTextInput =
  | { ok: true; value: string }
  | { ok: false; error: string }

/** Validate a required print-group / printer name input (trimmed, bounded). */
export function parseRequiredNameInput(
  value: unknown,
  label: string,
  maxLength: number,
): ParsedTextInput {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return { ok: false, error: `${label} IS REQUIRED` }
  if (text.length > maxLength) {
    return { ok: false, error: `${label} TOO LONG (MAX ${maxLength} CHARACTERS)` }
  }
  return { ok: true, value: text }
}

export function parseSwiftPosPrintGroupNameInput(value: unknown): ParsedTextInput {
  return parseRequiredNameInput(value, 'PRINT GROUP NAME', SWIFTPOS_PRINT_GROUP_NAME_MAX)
}

export function parseSwiftPosPrinterNameInput(value: unknown): ParsedTextInput {
  return parseRequiredNameInput(value, 'PRINTER NAME', SWIFTPOS_PRINTER_NAME_MAX)
}

/**
 * Parse a replace-set of local print-group ids. `undefined` means "untouched"
 * (`ids: null`); an array of non-empty strings is deduped; anything else is an
 * error.
 */
export function parsePrintGroupIdListInput(
  value: unknown,
): { ok: true; ids: string[] | null } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, ids: null }
  if (!Array.isArray(value)) {
    return { ok: false, error: 'PRINT GROUP IDS MUST BE A LIST' }
  }
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) {
      return { ok: false, error: 'PRINT GROUP IDS MUST BE NON-EMPTY STRINGS' }
    }
    const id = entry.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  return { ok: true, ids }
}

/** Validate an optional SwiftPOS print-group / category number (0..32767). */
export function parseOptionalSwiftPosNumberInput(
  value: unknown,
  label = 'PRINT GROUP NUMBER',
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null }
  const raw = typeof value === 'string' ? value.trim() : value
  if (raw === '') return { ok: true, value: null }
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw)
        ? Number(raw)
        : Number.NaN
  if (!Number.isInteger(n) || n < 0 || n > SWIFTPOS_PRINT_GROUP_NUMBER_MAX) {
    return {
      ok: false,
      error: `${label} MUST BE A WHOLE NUMBER BETWEEN 0 AND ${SWIFTPOS_PRINT_GROUP_NUMBER_MAX}`,
    }
  }
  return { ok: true, value: n }
}

export interface SwiftPosPrintGroupCategoryInfo {
  categoryNumber: number | null
  categoryName: string | null
}

/**
 * Canonical HOSPO category key: by SwiftPOS category number when known
 * (`#12`), falling back to the normalised category name. Product rows carry
 * `stockCategory` + `category`, so this stays stable when a category is renamed.
 */
export function swiftPosPrintGroupCategoryKey(
  categoryNumber: unknown,
  categoryName: unknown,
): string {
  const number = intOrNull(categoryNumber)
  if (number !== null) return `#${number}`
  return normaliseDocketPrintGroupCategoryKey(categoryName)
}

export interface SwiftPosPrintGroupInfo {
  printGroupNumber: number
  printGroupName: string | null
  categories: SwiftPosPrintGroupCategoryInfo[]
}

export interface SwiftPosPrinterMappingInfo {
  available: boolean
  note: string | null
}

export interface SwiftPosPrintGroupDetails {
  printGroups: SwiftPosPrintGroupInfo[]
  printerMapping: SwiftPosPrinterMappingInfo | null
}

export interface SwiftPosProductFilterLists {
  categories: { categoryNumber: number | null; categoryName: string | null }[]
  printGroups: { printGroupNumber: number; printGroupName: string | null }[]
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

function rawStringOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function intOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(n) && Number.isInteger(n) ? n : null
}

function bool(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const s = String(value ?? '').trim().toLowerCase()
  return s === 'true' || s === '1'
}

function parseCategories(raw: unknown): SwiftPosPrintGroupCategoryInfo[] {
  if (!Array.isArray(raw)) return []
  const out: SwiftPosPrintGroupCategoryInfo[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const categoryNumber = intOrNull(
      pick(r, 'categoryNumber', 'CategoryNumber', 'number', 'Number', 'value', 'Value'),
    )
    const categoryName = rawStringOrNull(
      pick(r, 'categoryName', 'CategoryName', 'name', 'Name', 'text', 'Text'),
    )
    if (categoryNumber === null && !categoryName) continue
    out.push({ categoryNumber, categoryName })
  }
  return out
}

/**
 * Parse `GET /api/print-groups` (§5.12) tolerantly. Groups are sorted by
 * `printGroupNumber` ascending (0 and 20 included). Missing `printerMapping`
 * stays null; an unrecognised payload yields empty groups.
 */
export function parsePrintGroupsResponse(raw: unknown): SwiftPosPrintGroupDetails {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const groupsRaw = Array.isArray(raw)
    ? raw
    : pick(source, 'printGroups', 'PrintGroups')
  const groups: SwiftPosPrintGroupInfo[] = []
  const byNumber = new Map<number, SwiftPosPrintGroupInfo>()

  if (Array.isArray(groupsRaw)) {
    for (const entry of groupsRaw) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const r = entry as Record<string, unknown>
      const printGroupNumber = intOrNull(
        pick(
          r,
          'printGroupNumber',
          'PrintGroupNumber',
          'number',
          'Number',
          'value',
          'Value',
        ),
      )
      if (printGroupNumber === null) continue
      const printGroupName = rawStringOrNull(
        pick(r, 'printGroupName', 'PrintGroupName', 'name', 'Name', 'text', 'Text'),
      )
      const categories = parseCategories(pick(r, 'categories', 'Categories'))
      const existing = byNumber.get(printGroupNumber)
      if (existing) {
        // Duplicate group row: merge unseen categories rather than duplicate.
        existing.categories.push(...categories)
        if (existing.printGroupName === null && printGroupName !== null) {
          existing.printGroupName = printGroupName
        }
        continue
      }
      const group: SwiftPosPrintGroupInfo = {
        printGroupNumber,
        printGroupName,
        categories,
      }
      byNumber.set(printGroupNumber, group)
      groups.push(group)
    }
  }

  groups.sort((a, b) => a.printGroupNumber - b.printGroupNumber)

  let printerMapping: SwiftPosPrinterMappingInfo | null = null
  const mappingRaw = pick(source, 'printerMapping', 'PrinterMapping')
  if (mappingRaw && typeof mappingRaw === 'object' && !Array.isArray(mappingRaw)) {
    const m = mappingRaw as Record<string, unknown>
    printerMapping = {
      available: bool(pick(m, 'available', 'Available')),
      note: rawStringOrNull(pick(m, 'note', 'Note')),
    }
  }

  return { printGroups: groups, printerMapping }
}

/** Parse `{ value, text }` lookup rows (lookups `printGroups` or product filters). */
function parseLookupGroups(raw: unknown, keys: string[]): SwiftPosPrintGroupInfo[] {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const listRaw = Array.isArray(raw) ? raw : pick(source, ...keys)
  if (!Array.isArray(listRaw)) return []
  const groups: SwiftPosPrintGroupInfo[] = []
  const seen = new Set<number>()
  for (const entry of listRaw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const printGroupNumber = intOrNull(
      pick(
        r,
        'printGroupNumber',
        'PrintGroupNumber',
        'number',
        'Number',
        'value',
        'Value',
      ),
    )
    if (printGroupNumber === null || seen.has(printGroupNumber)) continue
    seen.add(printGroupNumber)
    groups.push({
      printGroupNumber,
      printGroupName: rawStringOrNull(
        pick(r, 'printGroupName', 'PrintGroupName', 'text', 'Text', 'name', 'Name'),
      ),
      categories: [],
    })
  }
  return groups.sort((a, b) => a.printGroupNumber - b.printGroupNumber)
}

/** Parse the `printGroups` list from `GET /api/lookups` (§5.1). */
export function parseLookupPrintGroups(raw: unknown): SwiftPosPrintGroupInfo[] {
  return parseLookupGroups(raw, ['printGroups', 'PrintGroups'])
}

/** Parse `GET /api/product-filters` (lists only — no category→group mapping). */
export function parseProductFilters(raw: unknown): SwiftPosProductFilterLists {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const categoriesRaw = pick(source, 'categories', 'Categories')
  const categories: SwiftPosProductFilterLists['categories'] = []
  if (Array.isArray(categoriesRaw)) {
    for (const entry of categoriesRaw) {
      if (!entry || typeof entry !== 'object') continue
      const r = entry as Record<string, unknown>
      const categoryNumber = intOrNull(
        pick(r, 'categoryNumber', 'CategoryNumber', 'number', 'Number', 'value', 'Value'),
      )
      const categoryName = rawStringOrNull(
        pick(r, 'categoryName', 'CategoryName', 'text', 'Text', 'name', 'Name'),
      )
      if (categoryNumber === null && !categoryName) continue
      categories.push({ categoryNumber, categoryName })
    }
  }
  const printGroups = parseLookupGroups(source, ['printGroups', 'PrintGroups']).map(
    (group) => ({
      printGroupNumber: group.printGroupNumber,
      printGroupName: group.printGroupName,
    }),
  )
  return { categories, printGroups }
}

export interface SwiftPosFallbackProduct {
  category?: string | null
  categoryNumber?: number | null
  printGroupNumber?: number | null
  printGroupName?: string | null
}

/**
 * Build `/api/print-groups`-shaped details for an older SwiftDOSnet build from
 * the lookups / product-filters lists + product-master rows (the product row
 * carries `printGroup` and its category name/number).
 */
export function buildSwiftPosPrintGroupDetailsFromFallback(input: {
  lookupGroups?: readonly SwiftPosPrintGroupInfo[]
  filterLists?: SwiftPosProductFilterLists | null
  products?: readonly SwiftPosFallbackProduct[]
}): SwiftPosPrintGroupDetails {
  const groups = new Map<number, SwiftPosPrintGroupInfo>()
  const ensureGroup = (number: number, name?: string | null): SwiftPosPrintGroupInfo => {
    let group = groups.get(number)
    if (!group) {
      group = { printGroupNumber: number, printGroupName: null, categories: [] }
      groups.set(number, group)
    }
    const cleanName = typeof name === 'string' ? name : null
    if ((group.printGroupName === null || group.printGroupName === '') && cleanName) {
      group.printGroupName = cleanName
    }
    return group
  }

  for (const group of input.lookupGroups ?? []) {
    ensureGroup(group.printGroupNumber, group.printGroupName)
  }
  for (const group of input.filterLists?.printGroups ?? []) {
    ensureGroup(group.printGroupNumber, group.printGroupName)
  }

  for (const product of input.products ?? []) {
    const printGroupNumber = intOrNull(product?.printGroupNumber)
    if (printGroupNumber === null) continue
    const group = ensureGroup(printGroupNumber, product?.printGroupName ?? null)
    const categoryName = rawStringOrNull(product?.category)
    const categoryNumber = intOrNull(product?.categoryNumber)
    if (!categoryName && categoryNumber === null) continue
    const exists = group.categories.some(
      (cat) =>
        (categoryNumber !== null && cat.categoryNumber === categoryNumber) ||
        (normaliseDocketPrintGroupCategoryKey(categoryName) !== '' &&
          normaliseDocketPrintGroupCategoryKey(cat.categoryName) ===
            normaliseDocketPrintGroupCategoryKey(categoryName)),
    )
    if (!exists) group.categories.push({ categoryNumber, categoryName })
  }

  const list = [...groups.values()].sort(
    (a, b) => a.printGroupNumber - b.printGroupNumber,
  )
  for (const group of list) {
    group.categories.sort((a, b) => {
      const an = a.categoryNumber ?? Number.MAX_SAFE_INTEGER
      const bn = b.categoryNumber ?? Number.MAX_SAFE_INTEGER
      if (an !== bn) return an - bn
      return (a.categoryName ?? '').localeCompare(b.categoryName ?? '')
    })
  }

  return {
    printGroups: list,
    printerMapping: {
      available: false,
      note: SWIFTPOS_PRINTER_MAPPING_UNAVAILABLE_NOTE,
    },
  }
}

export interface PrintGroupImportExistingGroup {
  id: string
  name: string
  swiftPosPrintGroupNumber: number | null
}

export interface PrintGroupImportExistingCategory {
  categoryKey: string
  printGroupId: string
  swiftPosCategoryNumber?: number | null
}

export interface PrintGroupImportPlan {
  groupsToCreate: { swiftPosPrintGroupNumber: number; name: string }[]
  categoriesToCreate: {
    sourceGroupNumber: number
    categoryKey: string
    label: string
    swiftPosCategoryNumber: number | null
  }[]
  /** Existing group id matched per SwiftPOS print-group number. */
  matchedGroupIdsByNumber: Map<number, string>
  counts: {
    groupsCreated: number
    groupsMatched: number
    categoriesCreated: number
    categoriesExisting: number
  }
}

function normaliseGroupName(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

/**
 * Plan an idempotent copy of SwiftPOS print groups + category mapping into
 * HOSPO. Existing groups (matched by SwiftPOS number, then by name) are kept
 * untouched; existing category mappings are never overwritten or moved, so a
 * manual HOSPO move always wins over a later re-import.
 */
export function planSwiftPosPrintGroupImport(input: {
  details: SwiftPosPrintGroupDetails
  existingGroups: readonly PrintGroupImportExistingGroup[]
  existingCategories: readonly PrintGroupImportExistingCategory[]
}): PrintGroupImportPlan {
  const existingByNumber = new Map<number, PrintGroupImportExistingGroup>()
  const existingByName = new Map<string, PrintGroupImportExistingGroup>()
  for (const group of input.existingGroups) {
    const number = intOrNull(group.swiftPosPrintGroupNumber)
    if (number !== null && !existingByNumber.has(number)) existingByNumber.set(number, group)
    const name = normaliseGroupName(group.name)
    if (name && !existingByName.has(name)) existingByName.set(name, group)
  }

  const existingKeys = new Set<string>()
  const existingNumbers = new Set<number>()
  for (const category of input.existingCategories) {
    const key = normaliseDocketPrintGroupCategoryKey(category.categoryKey)
    if (key) existingKeys.add(key)
    const number = intOrNull(category.swiftPosCategoryNumber)
    if (number !== null) existingNumbers.add(number)
  }

  const groupsToCreate: PrintGroupImportPlan['groupsToCreate'] = []
  const categoriesToCreate: PrintGroupImportPlan['categoriesToCreate'] = []
  const matchedGroupIdsByNumber = new Map<number, string>()
  const usedGroupIds = new Set<string>()
  const plannedKeys = new Set<string>()
  const plannedNumbers = new Set<number>()
  let groupsMatched = 0
  let categoriesExisting = 0

  for (const group of input.details.printGroups) {
    const number = intOrNull(group.printGroupNumber)
    if (number === null) continue
    const cleanName = (group.printGroupName ?? '').trim()
    let match = existingByNumber.get(number)
    if (!match) {
      const byName = existingByName.get(normaliseGroupName(cleanName))
      if (byName && !usedGroupIds.has(byName.id)) match = byName
    }
    if (match) {
      usedGroupIds.add(match.id)
      matchedGroupIdsByNumber.set(number, match.id)
      groupsMatched += 1
    } else {
      groupsToCreate.push({
        swiftPosPrintGroupNumber: number,
        name: cleanName || `PRINT GROUP ${number}`,
      })
    }

    for (const category of group.categories ?? []) {
      const categoryNumber = intOrNull(category.categoryNumber)
      const categoryName = (category.categoryName ?? '').trim()
      const nameKey = normaliseDocketPrintGroupCategoryKey(categoryName)
      const categoryKey = swiftPosPrintGroupCategoryKey(categoryNumber, categoryName)
      if (!categoryKey) continue
      if (
        existingKeys.has(categoryKey) ||
        (nameKey && existingKeys.has(nameKey)) ||
        plannedKeys.has(categoryKey) ||
        (nameKey && plannedKeys.has(nameKey)) ||
        (categoryNumber !== null &&
          (existingNumbers.has(categoryNumber) || plannedNumbers.has(categoryNumber)))
      ) {
        categoriesExisting += 1
        continue
      }
      plannedKeys.add(categoryKey)
      if (nameKey) plannedKeys.add(nameKey)
      if (categoryNumber !== null) plannedNumbers.add(categoryNumber)
      categoriesToCreate.push({
        sourceGroupNumber: number,
        categoryKey,
        label:
          categoryName ||
          (categoryNumber !== null ? `CATEGORY ${categoryNumber}` : categoryKey),
        swiftPosCategoryNumber: categoryNumber,
      })
    }
  }

  return {
    groupsToCreate,
    categoriesToCreate,
    matchedGroupIdsByNumber,
    counts: {
      groupsCreated: groupsToCreate.length,
      groupsMatched,
      categoriesCreated: categoriesToCreate.length,
      categoriesExisting,
    },
  }
}
