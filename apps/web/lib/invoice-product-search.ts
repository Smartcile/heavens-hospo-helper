// Pure invoice-line match helpers (#717 slice 1). Prisma-free and fetch-free
// so the import preview match picker and its tests share one ranking and one
// match-reason label rule.

import { levenshteinRatio, tokenJaccard } from './import/similarity'
import { normaliseInvoiceText } from './invoice-match'

export interface InvoiceProductUom {
  id: string
  name: string
  baseUnit: string
  conversionRatio: number
  kind: string
}

/**
 * Inventory item shape shown in the invoice match picker. Mirrors the fields
 * `/api/admin/inventory` returns that the preview needs (category path, unit,
 * storage type, pack-conversion inputs and barcodes).
 */
export interface InvoiceProductItem {
  id: string
  name: string
  unit?: string | null
  storageType?: string | null
  category?: { id?: string; name?: string | null; tab?: string | null } | null
  densityGramsPerMl?: number | null
  weightPerUnitGrams?: number | null
  countingUnit?: InvoiceProductUom | null
  orderingUnit?: InvoiceProductUom | null
  barcodes?: { id: string; code: string; label: string | null }[] | null
}

/** `CATEGORY > ITEM NAME · UNIT · STORAGE TYPE` (blank parts omitted). */
export function formatProductOption(item: {
  name: string
  unit?: string | null
  storageType?: string | null
  category?: { name?: string | null } | null
}): string {
  const name = String(item.name ?? '').trim()
  const category = String(item.category?.name ?? '').trim()
  const base = category ? `${category} > ${name}` : name
  const meta = [String(item.unit ?? '').trim(), String(item.storageType ?? '').trim()].filter(
    Boolean,
  )
  return meta.length > 0 ? `${base} · ${meta.join(' · ')}` : base
}

export const PRODUCT_SEARCH_MIN_SCORE = 0.34

/**
 * Rank inventory items against an invoice description / search query.
 * Exact, prefix and substring name hits come first, then prefix-token matches,
 * then fuzzy token/Levenshtein similarity. An empty query returns every item
 * sorted by name (capped at `limit`).
 */
export function searchInvoiceProducts<T extends InvoiceProductItem>(
  query: string | null | undefined,
  items: readonly T[],
  limit = 100,
): T[] {
  const byName = [...items].sort((a, b) => a.name.localeCompare(b.name))
  const q = normaliseInvoiceText(query)
  if (!q) return byName.slice(0, limit)

  const queryTokens = q.split(' ')
  const scored: { item: T; score: number }[] = []
  for (const item of items) {
    const name = normaliseInvoiceText(item.name)
    if (!name) continue
    let score = 0
    if (name === q) {
      score = 1
    } else if (name.startsWith(q)) {
      score = 0.95
    } else if (name.includes(q)) {
      score = 0.9
    } else {
      const nameTokens = name.split(' ')
      const prefixMatch = queryTokens.every((token) =>
        nameTokens.some((nameToken) => nameToken.startsWith(token)),
      )
      if (prefixMatch) score = 0.8
      const jaccard = tokenJaccard(q, name)
      const ratio = levenshteinRatio(q, name)
      score = Math.max(score, jaccard, ratio)
    }
    if (score < PRODUCT_SEARCH_MIN_SCORE) continue
    scored.push({ item, score })
  }
  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
  return scored.slice(0, limit).map((entry) => entry.item)
}

export type LineMatchTone = 'success' | 'warning'

export interface LineMatchBadge {
  label: string
  tone: LineMatchTone
}

/**
 * Describe the current line match for the preview badge. Server matches keep
 * their reason (SKU / ALIAS / FUZZY); picking a different item (or a freshly
 * created product) is MANUAL MATCH; unlinked lines stay UNMATCHED / NEW (or
 * AMBIGUOUS — PICK AN ITEM when the fuzzy match was tied).
 */
export function describeInvoiceLineMatch(input: {
  status?: string | null
  reason?: string | null
  serverItemId?: string | null
  inventoryItemId?: string | null
}): LineMatchBadge {
  const selected = String(input.inventoryItemId ?? '').trim()
  const status = String(input.status ?? '').trim().toUpperCase()
  const reason = String(input.reason ?? '').trim().toUpperCase()
  const serverItemId = String(input.serverItemId ?? '').trim()

  if (selected) {
    const trustedReason = reason === 'SKU' || reason === 'ALIAS' || reason === 'FUZZY'
    if (serverItemId && selected === serverItemId && status === 'MATCHED' && trustedReason) {
      return { label: `MATCHED · ${reason}`, tone: 'success' }
    }
    return { label: 'MANUAL MATCH', tone: 'success' }
  }
  if (status === 'AMBIGUOUS') return { label: 'AMBIGUOUS — PICK AN ITEM', tone: 'warning' }
  return { label: 'UNMATCHED / NEW', tone: 'warning' }
}
