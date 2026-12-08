// Pure per-record claim keys and stale-claim planning for automation (#231
// Phase A). The DB unique key is `[venueId, lockKey]`; this module owns the
// key format so the bridge, the UI and the later apply path cannot drift.

export type ClaimTargetKind =
  | 'SUPPLIER_INVOICE'
  | 'DELIVERY'
  | 'INVENTORY_PRICE'
  | 'INVENTORY_STOCK'
  | 'PURCHASE_ORDER'

export const DEFAULT_CLAIM_TTL_MINUTES = 120

function part(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
}

/** A create is claimed by supplier + invoice number before the row exists. */
export function invoiceCreateLockKey(supplierId: string, invoiceNumber: string): string {
  return `invoice:${part(supplierId)}:${part(invoiceNumber)}`
}

/** An update is claimed by the existing invoice id. */
export function invoiceLockKey(invoiceId: string): string {
  return `invoice:${part(invoiceId)}`
}

export function deliveryLockKey(deliveryId: string): string {
  return `delivery:${part(deliveryId)}`
}

export function inventoryLockKey(inventoryItemId: string): string {
  return `inventory:${part(inventoryItemId)}`
}

/**
 * The lock key for a change target. A purchase-order link is a field on the
 * invoice change, not a separate write, so it has no claim.
 */
export function lockKeyForTarget(kind: string, targetId: string): string | null {
  switch (kind) {
    case 'SUPPLIER_INVOICE':
      return invoiceLockKey(targetId)
    case 'DELIVERY':
      return deliveryLockKey(targetId)
    case 'INVENTORY_PRICE':
    case 'INVENTORY_STOCK':
      return inventoryLockKey(targetId)
    default:
      return null
  }
}

export type ParsedLockKey =
  | { kind: 'invoice-create'; supplierId: string; invoiceNumber: string }
  | { kind: 'invoice'; recordId: string }
  | { kind: 'delivery'; recordId: string }
  | { kind: 'inventory'; recordId: string }
  | { kind: 'unknown'; raw: string }

export function parseLockKey(lockKey: string): ParsedLockKey {
  const raw = String(lockKey ?? '')
  const parts = raw.split(':')
  if (parts[0] === 'invoice' && parts.length === 3) {
    return { kind: 'invoice-create', supplierId: parts[1], invoiceNumber: parts[2] }
  }
  if (parts[0] === 'invoice' && parts.length === 2) {
    return { kind: 'invoice', recordId: parts[1] }
  }
  if (parts[0] === 'delivery' && parts.length === 2) {
    return { kind: 'delivery', recordId: parts[1] }
  }
  if (parts[0] === 'inventory' && parts.length === 2) {
    return { kind: 'inventory', recordId: parts[1] }
  }
  return { kind: 'unknown', raw }
}

export interface ClaimLike {
  lockKey: string
  acquiredById?: string | null
  acquiredAt?: string | Date | null
  expiresAt?: string | Date | null
  releasedAt?: string | Date | null
  deletedAt?: string | Date | null
}

function time(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

/** Live = not released, not soft-deleted, and either no expiry or in the future. */
export function isClaimActive(claim: ClaimLike, now: Date = new Date()): boolean {
  if (claim.releasedAt || claim.deletedAt) return false
  const expiresAt = time(claim.expiresAt)
  if (expiresAt === null) return true
  return expiresAt > now.getTime()
}

export function claimExpiry(now: Date, ttlMinutes: number = DEFAULT_CLAIM_TTL_MINUTES): Date {
  const minutes = Number.isFinite(ttlMinutes) && ttlMinutes > 0 ? ttlMinutes : DEFAULT_CLAIM_TTL_MINUTES
  return new Date(now.getTime() + minutes * 60_000)
}

export type ClaimPlan =
  | { action: 'CLAIM'; expiresAt: Date }
  | { action: 'RECLAIM'; expiresAt: Date }
  | { action: 'BLOCKED'; expiresAt: Date | null; heldBy: string | null }

/**
 * Plans acquiring `lockKey` given an existing row (live or soft-deleted).
 * No row or a stale row can be claimed; a live row blocks. Reclaiming revives
 * the soft-deleted row in place, so the unique key is never violated.
 */
export function planClaim(
  existing: ClaimLike | null | undefined,
  options: { now?: Date; ttlMinutes?: number } = {},
): ClaimPlan {
  const now = options.now ?? new Date()
  const expiresAt = claimExpiry(now, options.ttlMinutes)
  if (!existing) return { action: 'CLAIM', expiresAt }
  if (isClaimActive(existing, now)) {
    return {
      action: 'BLOCKED',
      expiresAt: time(existing.expiresAt) === null ? null : new Date(time(existing.expiresAt) as number),
      heldBy: existing.acquiredById ?? null,
    }
  }
  return { action: 'RECLAIM', expiresAt }
}
