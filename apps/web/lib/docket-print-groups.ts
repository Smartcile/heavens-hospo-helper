// HHH-local print-group scoping for live kitchen dockets (#630). Pure and
// Prisma-free so the server resolver and the client screens share one brain.
//
// A docket line resolves to a HOSPO print group in this order:
//   1. manual category mapping — the line's product category (inventoryCode ->
//      short-cached SwiftPOS product catalogue) is assigned to a print group;
//   2. the raw SwiftPOS `printGroupNumber` matched against a HOSPO group's
//      `swiftPosPrintGroupNumber`;
//   3. the raw SwiftPOS `printGroup` label matched against a HOSPO group name;
//   4. `null` (UNMAPPED). Instruction rows always follow their dish.
//
// Screens select ALL / PASS, one HOSPO group, or the UNMAPPED bucket. The
// selection is remembered per device/browser in localStorage keyed per venue;
// a missing/removed group falls back to ALL / PASS.

export const DOCKET_ALL_PRINT_GROUPS = '__ALL__'
export const DOCKET_UNMAPPED_PRINT_GROUP = '__UNMAPPED__'
export const DOCKET_PRINT_GROUP_STORAGE_PREFIX = 'hospo:dockets:printGroup:'
export const DOCKET_ALL_PRINT_GROUPS_LABEL = 'ALL / PASS'
export const DOCKET_UNMAPPED_PRINT_GROUP_LABEL = 'UNMAPPED'
export const DOCKET_PRINTER_MAPPING_UNAVAILABLE_NOTE =
  'SWIFTPOS DOES NOT EXPOSE A RELIABLE PRINT-GROUP TO KITCHEN-PRINTER MAPPING — MANAGE PRINTER ASSIGNMENTS LOCALLY.'

export interface DocketPrintGroupOption {
  id: string
  name: string
  swiftPosPrintGroupNumber?: number | null
  sortOrder?: number
}

export interface DocketPrintGroupCategoryEntry {
  categoryKey: string
  printGroupId: string
  swiftPosCategoryNumber?: number | null
}

export interface DocketPrintGroupProduct {
  inventoryCode: string
  category: string
  categoryNumber?: number | null
}

export interface DocketPrintGroupContext {
  groups: readonly DocketPrintGroupOption[]
  categories: readonly DocketPrintGroupCategoryEntry[]
  /** Short-cached SwiftPOS product catalogue rows used for manual category moves. */
  products?: readonly DocketPrintGroupProduct[]
}

export interface PrintGroupResolvableLine {
  printGroup?: string | null
  printGroupNumber?: number | null
  instruction?: boolean
  inventoryCode?: string
  printGroupId?: string | null
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** Normalised comparison key for a SwiftPOS product category label. */
export function normaliseDocketPrintGroupCategoryKey(value: unknown): string {
  return text(value).trim().replace(/\s+/g, ' ').toUpperCase()
}

function normaliseLabel(value: unknown): string {
  return text(value).trim().replace(/\s+/g, ' ').toLowerCase()
}

function intOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(n) && Number.isInteger(n) ? n : null
}

interface ResolverMaps {
  groupByNumber: Map<number, string>
  groupByName: Map<string, string>
  categoryByKey: Map<string, string>
  categoryByNumber: Map<number, string>
  productByCode: Map<string, { categoryKey: string; categoryNumber: number | null }>
}

function buildResolverMaps(context: DocketPrintGroupContext): ResolverMaps {
  const groupByNumber = new Map<number, string>()
  const groupByName = new Map<string, string>()
  for (const group of context.groups ?? []) {
    const id = typeof group.id === 'string' ? group.id.trim() : ''
    if (!id) continue
    const number = intOrNull(group.swiftPosPrintGroupNumber)
    if (number !== null && !groupByNumber.has(number)) groupByNumber.set(number, id)
    const name = normaliseLabel(group.name)
    if (name && !groupByName.has(name)) groupByName.set(name, id)
  }

  const categoryByKey = new Map<string, string>()
  const categoryByNumber = new Map<number, string>()
  for (const entry of context.categories ?? []) {
    if (!entry || typeof entry.printGroupId !== 'string' || !entry.printGroupId.trim()) continue
    const printGroupId = entry.printGroupId.trim()
    const key = normaliseDocketPrintGroupCategoryKey(entry.categoryKey)
    if (key && !categoryByKey.has(key)) categoryByKey.set(key, printGroupId)
    const number = intOrNull(entry.swiftPosCategoryNumber)
    if (number !== null && !categoryByNumber.has(number)) categoryByNumber.set(number, printGroupId)
  }

  const productByCode = new Map<string, { categoryKey: string; categoryNumber: number | null }>()
  for (const product of context.products ?? []) {
    const code = text(product?.inventoryCode).trim().toUpperCase()
    if (!code || productByCode.has(code)) continue
    productByCode.set(code, {
      categoryKey: normaliseDocketPrintGroupCategoryKey(product.category),
      categoryNumber: intOrNull(product.categoryNumber),
    })
  }

  return { groupByNumber, groupByName, categoryByKey, categoryByNumber, productByCode }
}

function resolveLineWithMaps(
  line: PrintGroupResolvableLine,
  maps: ResolverMaps,
): string | null {
  // 1. Manual category assignment wins.
  const inventoryCode = text(line.inventoryCode).trim().toUpperCase()
  if (inventoryCode) {
    const product = maps.productByCode.get(inventoryCode)
    if (product) {
      if (product.categoryNumber !== null) {
        const byNumber = maps.categoryByNumber.get(product.categoryNumber)
        if (byNumber) return byNumber
      }
      if (product.categoryKey) {
        const byKey = maps.categoryByKey.get(product.categoryKey)
        if (byKey) return byKey
      }
    }
  }

  // 2. Raw SwiftPOS print-group number.
  const number = intOrNull(line.printGroupNumber)
  if (number !== null) {
    const byNumber = maps.groupByNumber.get(number)
    if (byNumber) return byNumber
  }

  // 3. Raw SwiftPOS label.
  const label = normaliseLabel(line.printGroup)
  if (label) {
    const byName = maps.groupByName.get(label)
    if (byName) return byName
  }

  return null
}

/**
 * Resolve one docket line's HOSPO print-group id. Manual category mapping wins,
 * then the raw SwiftPOS `printGroupNumber`, then the raw label; `null` = UNMAPPED.
 */
export function resolveDocketLinePrintGroup(
  line: PrintGroupResolvableLine,
  context: DocketPrintGroupContext,
): string | null {
  return resolveLineWithMaps(line, buildResolverMaps(context))
}

/**
 * Resolve a ticket's lines in order; instruction rows follow the dish above
 * them (even when the instruction row itself carries print group 0/20). If an
 * instruction appears before any dish it resolves on its own.
 */
export function resolveDocketTicketPrintGroupIds(
  lines: readonly PrintGroupResolvableLine[],
  context: DocketPrintGroupContext,
): (string | null)[] {
  const maps = buildResolverMaps(context)
  const out: (string | null)[] = []
  let lastDishId: string | null | undefined
  for (const line of lines ?? []) {
    const instruction = line.instruction === true
    if (instruction && lastDishId !== undefined) {
      out.push(lastDishId)
      continue
    }
    const id = resolveLineWithMaps(line, maps)
    out.push(id)
    if (!instruction) lastDishId = id
  }
  return out
}

export function isDocketPrintGroupAllScope(scope: string | null | undefined): boolean {
  return !scope || scope === DOCKET_ALL_PRINT_GROUPS
}

export interface PrintGroupScopedLine extends PrintGroupResolvableLine {
  printGroupId?: string | null
}

/**
 * Filter a ticket's lines to the selected print-group scope.
 * - ALL / PASS (or blank) returns every line.
 * - `DOCKET_UNMAPPED_PRINT_GROUP` keeps only lines with no resolved group.
 * - A group id keeps only lines resolved to that group.
 * - Instructions with no `printGroupId` (older payloads) follow the dish above.
 */
export function filterDocketLinesByPrintGroup<L extends PrintGroupScopedLine>(
  lines: readonly L[],
  scope: string | null | undefined,
): L[] {
  if (isDocketPrintGroupAllScope(scope)) return [...(lines ?? [])]
  const target = String(scope)
  const kept: L[] = []
  let lastDishId: string | null = null
  let hasLastDish = false
  for (const line of lines ?? []) {
    const instruction = line.instruction === true
    const resolved = line.printGroupId
    const id: string | null =
      resolved !== undefined
        ? (resolved ?? null)
        : instruction && hasLastDish
          ? lastDishId
          : null
    if (!instruction) {
      lastDishId = id
      hasLastDish = true
    }
    const matches =
      target === DOCKET_UNMAPPED_PRINT_GROUP ? id === null : id === target
    if (matches) kept.push(line)
  }
  return kept
}

/**
 * Filter tickets to a print-group scope: a ticket only shows the lines for the
 * selected group, and tickets with no matching lines are hidden. A ticket
 * keeps its other fields untouched (additive `printGroupId` lives on lines).
 */
export function filterDocketsByPrintGroup<
  T extends { lines: L[] },
  L extends PrintGroupScopedLine,
>(dockets: readonly T[], scope: string | null | undefined): T[] {
  if (isDocketPrintGroupAllScope(scope)) return [...dockets]
  const out: T[] = []
  for (const docket of dockets) {
    const lines = filterDocketLinesByPrintGroup(docket.lines ?? [], scope)
    if (lines.length === 0) continue
    out.push({ ...docket, lines })
  }
  return out
}

/** Tolerant normaliser for the additive `printGroups` payload list. */
export function normaliseDocketPrintGroupOptions(raw: unknown): DocketPrintGroupOption[] {
  if (!Array.isArray(raw)) return []
  const out: DocketPrintGroupOption[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    const rawNumber =
      r.swiftPosPrintGroupNumber ?? r.swiftPosPrintGroupNo ?? r.printGroupNumber
    const rawSort = r.sortOrder
    out.push({
      id,
      name,
      swiftPosPrintGroupNumber: intOrNull(rawNumber),
      sortOrder:
        typeof rawSort === 'number' && Number.isFinite(rawSort) ? Math.trunc(rawSort) : 0,
    })
  }
  return out.sort(
    (a, b) =>
      (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
  )
}

export interface DocketPrintGroupFilterOption {
  value: string
  label: string
}

/** Dropdown options: ALL / PASS, each HOSPO group, then UNMAPPED. */
export function docketPrintGroupFilterOptions(
  groups: readonly DocketPrintGroupOption[],
): DocketPrintGroupFilterOption[] {
  const sorted = [...groups].sort(
    (a, b) =>
      (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
  )
  return [
    { value: DOCKET_ALL_PRINT_GROUPS, label: DOCKET_ALL_PRINT_GROUPS_LABEL },
    ...sorted.map((group) => ({
      value: group.id,
      label: group.name.trim().toUpperCase() || group.name,
    })),
    { value: DOCKET_UNMAPPED_PRINT_GROUP, label: DOCKET_UNMAPPED_PRINT_GROUP_LABEL },
  ]
}

export interface DocketPrintGroupStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Per-device/browser selection key, scoped per venue. */
export function docketPrintGroupStorageKey(venueId: string): string {
  const id = text(venueId).trim() || 'default'
  return `${DOCKET_PRINT_GROUP_STORAGE_PREFIX}${id}`
}

export function readDocketPrintGroupSelection(
  storage: DocketPrintGroupStorage | null | undefined,
  venueId: string,
): string {
  if (!storage) return DOCKET_ALL_PRINT_GROUPS
  try {
    const raw = storage.getItem(docketPrintGroupStorageKey(venueId))
    const value = typeof raw === 'string' ? raw.trim() : ''
    return value || DOCKET_ALL_PRINT_GROUPS
  } catch {
    return DOCKET_ALL_PRINT_GROUPS
  }
}

export function writeDocketPrintGroupSelection(
  storage: DocketPrintGroupStorage | null | undefined,
  venueId: string,
  value: string | null | undefined,
): void {
  if (!storage) return
  try {
    const next = text(value).trim() || DOCKET_ALL_PRINT_GROUPS
    storage.setItem(docketPrintGroupStorageKey(venueId), next)
  } catch {
    /* storage full / disabled — the inline state still works */
  }
}

/**
 * Keep a stored selection only when it is ALL, UNMAPPED, or a group that still
 * exists in the current payload; otherwise fall back to ALL / PASS.
 */
export function resolveDocketPrintGroupSelection(
  value: string | null | undefined,
  options: readonly { id: string }[],
): string {
  const raw = text(value).trim()
  if (!raw || raw === DOCKET_ALL_PRINT_GROUPS) return DOCKET_ALL_PRINT_GROUPS
  if (raw === DOCKET_UNMAPPED_PRINT_GROUP) return DOCKET_UNMAPPED_PRINT_GROUP
  return options.some((option) => option.id === raw) ? raw : DOCKET_ALL_PRINT_GROUPS
}
