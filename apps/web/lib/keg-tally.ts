// Pure keg tally helpers (#662). Prisma-free and client-safe: the API loads
// the keg-tagged items + ledger balance rows, and the UI/route share one
// definition of how kegs on hand are grouped by size.
//
// The tally counts kegs ON HAND using the same fallback as stock preview:
// a non-deleted StockBalance row wins, otherwise the opening baseline from
// `InventoryItem.totalQty` (`openingBalanceQty`). Nothing here writes to the
// stock ledger.

import { openingBalanceQty, roundQty, type OpeningItemLike } from './stock-ledger'

export type KegSizeParse = { ok: true; value: number | null } | { ok: false; error: string }

/**
 * Blank / null / undefined -> null. Otherwise a finite number of litres
 * greater than 0 and at most 100 (number or numeric string).
 */
export function parseOptionalKegSizeLitres(value: unknown): KegSizeParse {
  if (value === null || value === undefined) return { ok: true, value: null }
  let n: number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return { ok: true, value: null }
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      return { ok: false, error: 'KEG SIZE (L) MUST BE A NUMBER GREATER THAN 0 AND UP TO 100' }
    }
    n = Number(trimmed)
  } else if (typeof value === 'number') {
    n = value
  } else {
    return { ok: false, error: 'KEG SIZE (L) MUST BE A NUMBER GREATER THAN 0 AND UP TO 100' }
  }
  if (!Number.isFinite(n) || n <= 0 || n > 100) {
    return { ok: false, error: 'KEG SIZE (L) MUST BE A NUMBER GREATER THAN 0 AND UP TO 100' }
  }
  return { ok: true, value: n }
}

export interface KegTallyItemInput extends OpeningItemLike {
  id: string
  name: string
  kegSizeLitres?: number | null
  kegBrand?: string | null
  collectionPartnerId?: string | null
  partnerName?: string | null
  deletedAt?: Date | string | null
}

export interface KegTallyBalanceInput {
  inventoryItemId: string
  qty: number
  unit?: string | null
  deletedAt?: Date | string | null
}

export interface KegTallyEntry {
  id: string
  name: string
  brand: string | null
  partnerId: string | null
  partnerName: string | null
  qty: number
  unit: string
}

export interface KegTallyGroup {
  litres: number
  label: string
  totalQty: number
  items: KegTallyEntry[]
}

export interface KegTally {
  sizes: KegTallyGroup[]
  grandTotal: number
}

/** "50L" / "19.5L" — trailing zeros trimmed. */
export function formatKegSize(litres: number): string {
  if (!Number.isFinite(litres)) return String(litres)
  const rounded = Math.round(litres * 100) / 100
  return `${rounded}L`
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

function compareNullable(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a.localeCompare(b)
}

/**
 * Build the keg tally: live keg-tagged items grouped by size (litres desc),
 * each group carrying its item/brand/partner breakdown and total, plus the
 * grand total. Balance rows are the ledger cache; items without a live row
 * fall back to `openingBalanceQty` without touching the ledger.
 */
export function buildKegTally(
  items: readonly KegTallyItemInput[],
  balances: readonly KegTallyBalanceInput[] = [],
): KegTally {
  const balanceById = new Map<string, { qty: number; unit: string | null }>()
  for (const row of balances) {
    if (!row || row.deletedAt != null) continue
    const id = typeof row.inventoryItemId === 'string' ? row.inventoryItemId.trim() : ''
    if (!id) continue
    balanceById.set(id, { qty: Number(row.qty) || 0, unit: cleanText(row.unit) })
  }

  const bySize = new Map<number, KegTallyEntry[]>()
  for (const item of items) {
    if (!item || item.deletedAt != null) continue
    if (item.kegSizeLitres == null) continue
    const litres = Number(item.kegSizeLitres)
    if (!Number.isFinite(litres) || litres <= 0) continue

    const balance = balanceById.get(item.id)
    let qty: number
    let unit: string
    if (balance) {
      qty = roundQty(balance.qty)
      unit = balance.unit ?? openingBalanceQty(item).unit
    } else {
      const opening = openingBalanceQty(item)
      qty = roundQty(opening.qty)
      unit = opening.unit
    }

    const entry: KegTallyEntry = {
      id: item.id,
      name: item.name,
      brand: cleanText(item.kegBrand),
      partnerId: cleanText(item.collectionPartnerId),
      partnerName: cleanText(item.partnerName),
      qty,
      unit,
    }
    const group = bySize.get(litres) ?? []
    group.push(entry)
    bySize.set(litres, group)
  }

  const sizes: KegTallyGroup[] = [...bySize.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([litres, entries]) => {
      const sorted = [...entries].sort(
        (a, b) =>
          compareNullable(a.brand, b.brand) ||
          compareNullable(a.partnerName, b.partnerName) ||
          a.name.localeCompare(b.name),
      )
      const totalQty = roundQty(sorted.reduce((sum, entry) => sum + entry.qty, 0))
      return { litres, label: formatKegSize(litres), totalQty, items: sorted }
    })

  const grandTotal = roundQty(sizes.reduce((sum, group) => sum + group.totalQty, 0))
  return { sizes, grandTotal }
}
