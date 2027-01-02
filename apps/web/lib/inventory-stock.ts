// On-hand stock for an inventory item (#704). Pure and Prisma-free so the
// worker inventory API, the worker client and tests share one rule.
//
// Same rule as `stockOnHand` in RecipesClient.tsx (#703): the live stock ledger
// balance wins when present; otherwise the item's opening `totalQty` is used.
// Read-only — posting to the ledger (#116) is out of scope; a worker-entered
// opening quantity writes `totalQty` only.

export interface StockBalanceLike {
  qty: number
  unit?: string | null
  deletedAt?: Date | string | null
}

export interface InventoryStockItemLike {
  totalQty?: number | null
  unit?: string | null
  stockBalance?: StockBalanceLike | null
}

export interface OnHand {
  qty: number
  unit: string
}

/** Live ledger balance when a non-deleted balance exists, else `totalQty`. */
export function resolveOnHand(item: InventoryStockItemLike | null | undefined): OnHand {
  const unit = typeof item?.unit === 'string' ? item.unit : ''
  const balance = item?.stockBalance && !item.stockBalance.deletedAt ? item.stockBalance : null
  if (balance && Number.isFinite(balance.qty)) {
    return { qty: balance.qty, unit: balance.unit || unit }
  }
  const qty = Number(item?.totalQty ?? 0)
  return { qty: Number.isFinite(qty) ? qty : 0, unit }
}
