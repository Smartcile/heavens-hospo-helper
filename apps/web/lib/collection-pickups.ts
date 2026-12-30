// Pure helpers for keg/crate collection pickups (#662). Prisma-free and
// client-safe: shared by the pickup routes, the KEGS panel and their tests.

import { dayKeyToUtcDate, isDateKey } from './supplier-deliveries'

export type CollectionPickupStatus = 'REQUESTED' | 'BOOKED' | 'COLLECTED' | 'CANCELLED'

export const COLLECTION_PICKUP_STATUSES: readonly CollectionPickupStatus[] = [
  'REQUESTED',
  'BOOKED',
  'COLLECTED',
  'CANCELLED',
]

/** Allowed status moves. COLLECTED and CANCELLED are terminal. */
export const PICKUP_TRANSITIONS: Record<
  CollectionPickupStatus,
  readonly CollectionPickupStatus[]
> = {
  REQUESTED: ['BOOKED', 'COLLECTED', 'CANCELLED'],
  BOOKED: ['COLLECTED', 'CANCELLED'],
  COLLECTED: [],
  CANCELLED: [],
}

export function isCollectionPickupStatus(value: unknown): value is CollectionPickupStatus {
  return (
    typeof value === 'string' &&
    (COLLECTION_PICKUP_STATUSES as readonly string[]).includes(value)
  )
}

export function canTransitionPickup(
  from: CollectionPickupStatus | string,
  to: CollectionPickupStatus | string,
): boolean {
  if (!isCollectionPickupStatus(from) || !isCollectionPickupStatus(to)) return false
  return PICKUP_TRANSITIONS[from].includes(to)
}

export interface PickupStamps {
  bookedAt?: Date
  collectedAt?: Date
  cancelledAt?: Date
}

/** The timestamp to stamp when a pickup moves INTO the given status. */
export function nextPickupStamps(status: CollectionPickupStatus, now: Date = new Date()): PickupStamps {
  switch (status) {
    case 'BOOKED':
      return { bookedAt: now }
    case 'COLLECTED':
      return { collectedAt: now }
    case 'CANCELLED':
      return { cancelledAt: now }
    default:
      return {}
  }
}

export interface PickupLineDraft {
  inventoryItemId: string
  qty: number
  note: string | null
}

export type PickupParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

function parseQty(value: unknown): number | null {
  let n: number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    n = Number(trimmed)
  } else if (typeof value === 'number') {
    n = value
  } else {
    return null
  }
  if (!Number.isSafeInteger(n) || n < 1) return null
  return n
}

/**
 * Validate pickup lines: non-empty list, each line has an item id and a whole
 * quantity >= 1. Duplicate item ids are merged (quantities summed) so the
 * result matches the `@@unique([pickupId, inventoryItemId])` constraint.
 */
export function parsePickupLines(value: unknown): PickupParseResult<PickupLineDraft[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'PICKUP LINES MUST BE A LIST' }
  }
  const byItem = new Map<string, PickupLineDraft>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'EACH PICKUP LINE MUST BE AN OBJECT' }
    }
    const line = raw as Record<string, unknown>
    const inventoryItemId = cleanText(line.inventoryItemId)
    if (!inventoryItemId) {
      return { ok: false, error: 'EACH PICKUP LINE NEEDS AN ITEM' }
    }
    const qty = parseQty(line.qty)
    if (qty === null) {
      return { ok: false, error: 'PICKUP QUANTITY MUST BE A WHOLE NUMBER OF 1 OR MORE' }
    }
    const note = cleanText(line.note)
    const existing = byItem.get(inventoryItemId)
    if (existing) {
      const mergedQty = existing.qty + qty
      if (!Number.isSafeInteger(mergedQty)) {
        return { ok: false, error: 'PICKUP QUANTITY IS TOO LARGE' }
      }
      existing.qty = mergedQty
      if (note && !existing.note) existing.note = note
      else if (note && existing.note && !existing.note.split('; ').includes(note)) {
        existing.note = `${existing.note}; ${note}`
      }
    } else {
      byItem.set(inventoryItemId, { inventoryItemId, qty, note })
    }
  }
  if (byItem.size === 0) {
    return { ok: false, error: 'AT LEAST ONE PICKUP LINE IS REQUIRED' }
  }
  return { ok: true, value: [...byItem.values()] }
}

/**
 * Blank / null -> null; else a real calendar day `YYYY-MM-DD` converted to UTC
 * midnight (matching the `@db.Date` column). Invalid input is rejected.
 */
export function parsePickupDate(value: unknown): PickupParseResult<Date | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') {
    return { ok: false, error: 'PICKUP DATE MUST BE A VALID DAY (YYYY-MM-DD)' }
  }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: null }
  if (!isDateKey(trimmed)) {
    return { ok: false, error: 'PICKUP DATE MUST BE A VALID DAY (YYYY-MM-DD)' }
  }
  return { ok: true, value: dayKeyToUtcDate(trimmed) }
}

export interface PartnerContactSource {
  email?: string | null
  portalUrl?: string | null
}

export interface LinkedSupplierContact {
  repEmail?: string | null
  email?: string | null
}

export interface PartnerContact {
  email: string | null
  portalUrl: string | null
}

/**
 * Resolve how to contact a collection partner: its own email first, else the
 * linked supplier's rep email, else the supplier's general email. Missing
 * values stay null — never invented.
 */
export function resolvePartnerContact(
  partner: PartnerContactSource | null | undefined,
  supplier?: LinkedSupplierContact | null,
): PartnerContact {
  const email =
    cleanText(partner?.email) ??
    cleanText(supplier?.repEmail) ??
    cleanText(supplier?.email) ??
    null
  return {
    email,
    portalUrl: cleanText(partner?.portalUrl),
  }
}
