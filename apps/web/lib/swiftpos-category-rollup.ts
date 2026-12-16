// Sales rolled up by product ledger category (#465). Pure and Prisma-free.
//
// Matched sales are grouped by each product's normalised `ledgerCategory`;
// products with none land in UNCATEGORISED, POS sales with no local product in
// UNMATCHED and duplicate-code sales in AMBIGUOUS, so the rows reconcile to the
// matched + unmatched + ambiguous sales total. `complete` mirrors the report's
// partial/truncated flags — an incomplete rollup never claims to be whole. The
// rollup is computed on request; nothing is persisted.

import { normaliseLedgerCategory } from './ledger-category'
import type { AmbiguousSale, MatchedSale, SwiftPosSale } from './swiftpos'

export const UNCATEGORISED_LEDGER_CATEGORY = 'UNCATEGORISED'
export const UNMATCHED_LEDGER_CATEGORY = 'UNMATCHED'
export const AMBIGUOUS_LEDGER_CATEGORY = 'AMBIGUOUS'

export interface LedgerCategoryRollupRow {
  ledgerCategory: string
  qty: number
  gross: number
  net: number
  productCount: number
  sharePct: number
}

export interface LedgerCategoryRollupTotals {
  qty: number
  gross: number
  net: number
  productCount: number
}

export interface LedgerCategoryRollup {
  rows: LedgerCategoryRollupRow[]
  totals: LedgerCategoryRollupTotals
  complete: boolean
}

interface Bucket {
  qty: number
  gross: number
  net: number
  products: Set<string>
}

function bucketFor(buckets: Map<string, Bucket>, label: string): Bucket {
  const existing = buckets.get(label)
  if (existing) return existing
  const created: Bucket = { qty: 0, gross: 0, net: 0, products: new Set() }
  buckets.set(label, created)
  return created
}

function addSale(
  bucket: Bucket,
  product: string,
  sale: SwiftPosSale,
  allProducts: Set<string>,
): void {
  bucket.qty += sale.qty
  bucket.gross += sale.gross
  bucket.net += sale.net
  bucket.products.add(product)
  allProducts.add(product)
}

function saleIdentity(sale: SwiftPosSale): string {
  return `sale:${sale.inventoryCode.trim().toUpperCase()}`
}

/** Named categories first (A–Z), then UNCATEGORISED, UNMATCHED, AMBIGUOUS. */
function sortRank(label: string): number {
  if (label === UNCATEGORISED_LEDGER_CATEGORY) return 1
  if (label === UNMATCHED_LEDGER_CATEGORY) return 2
  if (label === AMBIGUOUS_LEDGER_CATEGORY) return 3
  return 0
}

export function rollupSalesByLedgerCategory(
  matched: readonly MatchedSale[],
  unmatched: readonly SwiftPosSale[],
  ambiguous: readonly AmbiguousSale[],
  categoryByItemId: ReadonlyMap<string, string | null | undefined>,
  flags: { partial?: boolean; truncated?: boolean } = {},
): LedgerCategoryRollup {
  const buckets = new Map<string, Bucket>()
  const allProducts = new Set<string>()
  let totalQty = 0
  let totalGross = 0
  let totalNet = 0

  for (const sale of matched) {
    const itemId = sale.itemId ?? null
    const category = normaliseLedgerCategory(itemId ? categoryByItemId.get(itemId) : null)
    const bucket = bucketFor(buckets, category ?? UNCATEGORISED_LEDGER_CATEGORY)
    addSale(bucket, itemId ? `item:${itemId}` : saleIdentity(sale), sale, allProducts)
    totalQty += sale.qty
    totalGross += sale.gross
    totalNet += sale.net
  }
  for (const sale of unmatched) {
    const bucket = bucketFor(buckets, UNMATCHED_LEDGER_CATEGORY)
    addSale(bucket, saleIdentity(sale), sale, allProducts)
    totalQty += sale.qty
    totalGross += sale.gross
    totalNet += sale.net
  }
  for (const entry of ambiguous) {
    const bucket = bucketFor(buckets, AMBIGUOUS_LEDGER_CATEGORY)
    addSale(bucket, saleIdentity(entry.sale), entry.sale, allProducts)
    totalQty += entry.sale.qty
    totalGross += entry.sale.gross
    totalNet += entry.sale.net
  }

  const rows: LedgerCategoryRollupRow[] = [...buckets.entries()]
    .map(([ledgerCategory, bucket]) => ({
      ledgerCategory,
      qty: bucket.qty,
      gross: bucket.gross,
      net: bucket.net,
      productCount: bucket.products.size,
      sharePct: totalGross > 0 ? Math.round((bucket.gross / totalGross) * 1000) / 10 : 0,
    }))
    .sort((a, b) => {
      const rank = sortRank(a.ledgerCategory) - sortRank(b.ledgerCategory)
      if (rank !== 0) return rank
      return a.ledgerCategory.localeCompare(b.ledgerCategory)
    })

  return {
    rows,
    totals: { qty: totalQty, gross: totalGross, net: totalNet, productCount: allProducts.size },
    complete: !flags.partial && !flags.truncated,
  }
}
