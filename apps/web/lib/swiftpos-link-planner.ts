// Pure planning / suggestion / CSV helpers for linking SwiftPOS products to
// local menu items. No Prisma, no network — shared by the single PUT route,
// the bulk route, the menu-links UI and (later) the product-import flow.
// See MENUS.md §8.

import { toCsv } from '@/lib/csv'
import {
  levenshteinRatio,
  normaliseImportKey,
  tokenJaccard,
} from '@/lib/import/similarity'
import {
  codeKey,
  linkedMenuItemLabel,
  type CodeGroup,
  type LinkedMenuItem,
  type MenuItemRef,
  type ProductLinkRow,
  type SwiftPosProduct,
} from '@/lib/swiftpos-products'

export { codeKey }

/** Maximum number of pairs accepted by one bulk-link request. */
export const MAX_BULK_LINKS = 200

export interface BulkLinkPair {
  menuItemId: string
  inventoryCode: string
}

export type BulkLinkStatus = 'READY' | 'REPLACE' | 'NOOP' | 'CONFLICT'

export type BulkLinkIssue =
  | 'CODE_TAKEN'
  | 'CODE_REPEATED'
  | 'ITEM_REPEATED'
  | 'UNKNOWN_ITEM'
  | 'BLANK_CODE'

export interface BulkLinkConflict {
  index: number
  menuItemId: string
  inventoryCode: string
  issue: BulkLinkIssue
  holder: LinkedMenuItem | null
  message: string
}

export interface BulkLinkRow {
  index: number
  menuItemId: string
  inventoryCode: string
  codeKey: string
  itemName: string | null
  currentCode: string | null
  status: BulkLinkStatus
  issue: BulkLinkIssue | null
  holder: LinkedMenuItem | null
  message: string | null
}

export interface BulkLinkCounts {
  total: number
  ready: number
  replace: number
  noop: number
  conflict: number
}

export interface BulkLinkPlan {
  rows: BulkLinkRow[]
  counts: BulkLinkCounts
  conflicts: BulkLinkConflict[]
  canApply: boolean
}

/** The 409 message shared by the single PUT and the bulk route. */
export function codeConflictMessage(holderName: string, inventoryCode: string): string {
  return `${holderName} IS ALREADY LINKED TO SWIFTPOS CODE ${inventoryCode}`
}

/**
 * The first other local product already holding `code` (case-insensitive).
 * `excludeItemId` is the product being written — re-saving its own code is not
 * a conflict.
 */
export function findCodeHolder(
  menuItems: Pick<MenuItemRef, 'id' | 'name' | 'swiftPosId'>[],
  excludeItemId: string | null | undefined,
  code: string,
): LinkedMenuItem | null {
  const key = codeKey(code)
  if (!key) return null
  for (const item of menuItems) {
    if (item.id === excludeItemId || !item.swiftPosId) continue
    if (codeKey(item.swiftPosId) === key) return { id: item.id, name: item.name }
  }
  return null
}

function conflictMessage(
  issue: BulkLinkIssue,
  holderName: string | null,
  inventoryCode: string,
): string {
  switch (issue) {
    case 'CODE_TAKEN':
      return codeConflictMessage(holderName ?? 'ANOTHER PRODUCT', inventoryCode)
    case 'CODE_REPEATED':
      return 'SWIFTPOS CODE APPEARS MORE THAN ONCE'
    case 'ITEM_REPEATED':
      return 'LOCAL PRODUCT APPEARS MORE THAN ONCE'
    case 'UNKNOWN_ITEM':
      return 'LOCAL PRODUCT NOT FOUND IN THIS VENUE'
    case 'BLANK_CODE':
      return 'SWIFTPOS CODE REQUIRED'
  }
}

/**
 * Plan a bulk link batch. All-or-nothing: `canApply` is false whenever any row
 * conflicts. The server re-runs the same planner before writing.
 */
export function planBulkLinks(pairs: BulkLinkPair[], menuItems: MenuItemRef[]): BulkLinkPlan {
  const byId = new Map<string, MenuItemRef>()
  for (const item of menuItems) byId.set(item.id, item)

  const itemCounts = new Map<string, number>()
  const codeCounts = new Map<string, number>()
  const normalised = pairs.map((pair) => {
    const menuItemId = String(pair.menuItemId ?? '').trim()
    const inventoryCode = String(pair.inventoryCode ?? '').trim()
    const key = codeKey(inventoryCode)
    if (menuItemId) itemCounts.set(menuItemId, (itemCounts.get(menuItemId) ?? 0) + 1)
    if (key) codeCounts.set(key, (codeCounts.get(key) ?? 0) + 1)
    return { menuItemId, inventoryCode, key }
  })

  const rows: BulkLinkRow[] = normalised.map((pair, index) => {
    const item = pair.menuItemId ? byId.get(pair.menuItemId) ?? null : null
    const currentCode = item?.swiftPosId?.trim() || null

    const setConflict = (
      issue: BulkLinkIssue,
      holder: LinkedMenuItem | null = null,
    ): BulkLinkRow => ({
      index,
      menuItemId: pair.menuItemId,
      inventoryCode: pair.inventoryCode,
      codeKey: pair.key,
      itemName: item?.name ?? null,
      currentCode,
      status: 'CONFLICT',
      issue,
      holder,
      message: conflictMessage(issue, holder?.name ?? null, pair.inventoryCode),
    })

    if (!pair.key) return setConflict('BLANK_CODE')
    if (!item) return setConflict('UNKNOWN_ITEM')
    if ((itemCounts.get(item.id) ?? 0) > 1) return setConflict('ITEM_REPEATED')
    if ((codeCounts.get(pair.key) ?? 0) > 1) return setConflict('CODE_REPEATED')

    const holder = findCodeHolder(menuItems, item.id, pair.inventoryCode)
    if (holder) return setConflict('CODE_TAKEN', holder)

    if (currentCode && codeKey(currentCode) === pair.key) {
      return {
        index,
        menuItemId: item.id,
        inventoryCode: pair.inventoryCode,
        codeKey: pair.key,
        itemName: item.name,
        currentCode,
        status: 'NOOP',
        issue: null,
        holder: null,
        message: null,
      }
    }

    const status: BulkLinkStatus = currentCode ? 'REPLACE' : 'READY'
    return {
      index,
      menuItemId: item.id,
      inventoryCode: pair.inventoryCode,
      codeKey: pair.key,
      itemName: item.name,
      currentCode,
      status,
      issue: null,
      holder: null,
      message: null,
    }
  })

  const counts: BulkLinkCounts = {
    total: rows.length,
    ready: rows.filter((r) => r.status === 'READY').length,
    replace: rows.filter((r) => r.status === 'REPLACE').length,
    noop: rows.filter((r) => r.status === 'NOOP').length,
    conflict: rows.filter((r) => r.status === 'CONFLICT').length,
  }
  const conflicts: BulkLinkConflict[] = rows
    .filter((r) => r.status === 'CONFLICT')
    .map((r) => ({
      index: r.index,
      menuItemId: r.menuItemId,
      inventoryCode: r.inventoryCode,
      issue: r.issue as BulkLinkIssue,
      holder: r.holder,
      message: r.message ?? 'CONFLICT',
    }))

  return {
    rows,
    counts,
    conflicts,
    canApply: rows.length > 0 && counts.conflict === 0,
  }
}

export type SuggestionReason = 'CODE_AS_NAME' | 'NAME' | 'SIMILAR'

export type SuggestionRow = SwiftPosProduct & { linked?: LinkedMenuItem[] }

export interface SuggestionCandidate {
  menuItemId: string
  name: string
  score: number
  reason: SuggestionReason
  currentCode: string | null
}

export interface ProductSuggestion {
  inventoryCode: string
  menuItemId: string | null
  reason: SuggestionReason | null
  score: number
  ambiguous: boolean
  candidates: SuggestionCandidate[]
}

const AMBIGUOUS_DELTA = 0.05
const MIN_JACCARD = 0.5
const MIN_LEVENSHTEIN = 0.75

const REASON_RANK: Record<SuggestionReason, number> = {
  CODE_AS_NAME: 0,
  NAME: 1,
  SIMILAR: 2,
}

function scoreCandidate(
  row: SuggestionRow,
  item: MenuItemRef,
): { score: number; reason: SuggestionReason } | null {
  const normCode = normaliseImportKey(row.inventoryCode)
  const normDescription = normaliseImportKey(row.description)
  const normName = normaliseImportKey(item.name)
  if (!normName) return null

  if (normCode && normName === normCode) return { score: 1, reason: 'CODE_AS_NAME' }
  if (normDescription && normName === normDescription) return { score: 1, reason: 'NAME' }
  if (!normDescription) return null

  const jaccard = tokenJaccard(normDescription, item.name)
  const ratio = levenshteinRatio(normDescription, item.name)
  if (jaccard < MIN_JACCARD && ratio < MIN_LEVENSHTEIN) return null
  return { score: Math.max(jaccard, ratio), reason: 'SIMILAR' }
}

/**
 * Suggest a local product for each unlinked SwiftPOS row. Exact code-as-name
 * wins, then exact description match, then token/string similarity. Ambiguous
 * ties return `menuItemId: null` and are never preselected. Orphan-coded local
 * products can be suggested as relinks only when the POS catalogue is complete
 * (`truncated` false).
 */
export function suggestProductLinks(
  rows: SuggestionRow[],
  menuItems: MenuItemRef[],
  options?: { truncated?: boolean },
): ProductSuggestion[] {
  const truncated = options?.truncated === true
  const productCodes = new Set(rows.map((row) => codeKey(row.inventoryCode)).filter(Boolean))
  const linkedCodes = new Set<string>()
  for (const item of menuItems) {
    if (item.swiftPosId && item.swiftPosId.trim()) linkedCodes.add(codeKey(item.swiftPosId))
  }

  const candidateItems = menuItems.filter((item) => {
    if (!item.swiftPosId || !item.swiftPosId.trim()) return true
    if (truncated) return false
    return !productCodes.has(codeKey(item.swiftPosId))
  })

  const suggestions: ProductSuggestion[] = []
  for (const row of rows) {
    const key = codeKey(row.inventoryCode)
    const isLinked =
      row.linked !== undefined ? row.linked.length > 0 : key ? linkedCodes.has(key) : false
    if (isLinked) continue

    const candidates: SuggestionCandidate[] = []
    for (const item of candidateItems) {
      const match = scoreCandidate(row, item)
      if (!match) continue
      candidates.push({
        menuItemId: item.id,
        name: item.name,
        score: match.score,
        reason: match.reason,
        currentCode: item.swiftPosId?.trim() || null,
      })
    }

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (REASON_RANK[a.reason] !== REASON_RANK[b.reason]) {
        return REASON_RANK[a.reason] - REASON_RANK[b.reason]
      }
      return a.name.localeCompare(b.name) || a.menuItemId.localeCompare(b.menuItemId)
    })

    const best = candidates[0] ?? null
    const next = candidates[1] ?? null
    const ambiguous = Boolean(best && next && best.score - next.score <= AMBIGUOUS_DELTA + 1e-9)

    suggestions.push({
      inventoryCode: row.inventoryCode,
      menuItemId: ambiguous || !best ? null : best.menuItemId,
      reason: best?.reason ?? null,
      score: best?.score ?? 0,
      ambiguous,
      candidates: candidates.slice(0, 3),
    })
  }
  return suggestions
}

// ── CSV reports ────────────────────────────────────────────────────────────
// Formula-injection parity: `lib/csv.ts` does not prefix a leading `=`, so
// vendor descriptions behave exactly like every other admin export.

export type MenuLinkCsvKind = 'unmatched' | 'orphans'

export function menuLinkCsvFilename(
  kind: MenuLinkCsvKind,
  date: Date | string = new Date(),
): string {
  const day = typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10)
  return kind === 'unmatched'
    ? `swiftpos-unmatched-products-${day}.csv`
    : `swiftpos-orphan-codes-${day}.csv`
}

/** Unlinked SwiftPOS products only — LINKED rows are not part of the report. */
export function unmatchedProductsCsv(rows: ProductLinkRow[]): string {
  const out: (string | number)[][] = [
    ['CODE', 'DESCRIPTION', 'CATEGORY', 'PRINT/MASTER GROUP', 'PRICE', 'ACTIVE', 'DISCONTINUED'],
  ]
  for (const row of rows) {
    if (row.linked.length > 0) continue
    const groups = [row.printGroupName, row.masterGroupName].filter(Boolean).join(' · ')
    out.push([
      row.inventoryCode,
      row.description,
      row.category,
      groups,
      row.price,
      row.active ? 'YES' : 'NO',
      row.discontinued ? 'YES' : 'NO',
    ])
  }
  return toCsv(out)
}

/** One row per local product/serve inside the orphan code groups. */
export function orphanCodesCsv(orphans: CodeGroup[]): string {
  const out: (string | number)[][] = [['CODE', 'LOCAL PRODUCT']]
  for (const group of orphans) {
    for (const item of group.items) out.push([group.code, linkedMenuItemLabel(item)])
  }
  return toCsv(out)
}
