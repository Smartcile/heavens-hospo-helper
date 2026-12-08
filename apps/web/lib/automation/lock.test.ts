import { describe, expect, it } from 'vitest'
import {
  claimExpiry,
  deliveryLockKey,
  DEFAULT_CLAIM_TTL_MINUTES,
  inventoryLockKey,
  invoiceCreateLockKey,
  invoiceLockKey,
  isClaimActive,
  lockKeyForTarget,
  parseLockKey,
  planClaim,
} from './lock'

describe('automation lock keys', () => {
  it('builds stable invoice, delivery and inventory keys', () => {
    expect(invoiceCreateLockKey(' supp-1 ', ' inv 42 ')).toBe('invoice:SUPP-1:INV 42')
    expect(invoiceLockKey('abc')).toBe('invoice:ABC')
    expect(deliveryLockKey('d1')).toBe('delivery:D1')
    expect(inventoryLockKey('i1')).toBe('inventory:I1')
    expect(lockKeyForTarget('SUPPLIER_INVOICE', 'inv-1')).toBe('invoice:INV-1')
    expect(lockKeyForTarget('DELIVERY', 'd1')).toBe('delivery:D1')
    expect(lockKeyForTarget('INVENTORY_PRICE', 'i1')).toBe('inventory:I1')
    expect(lockKeyForTarget('INVENTORY_STOCK', 'i1')).toBe('inventory:I1')
    expect(lockKeyForTarget('PURCHASE_ORDER', 'po1')).toBeNull()
  })

  it('parses each key shape and flags unknown keys', () => {
    expect(parseLockKey('invoice:SUP:INV-1')).toEqual({
      kind: 'invoice-create',
      supplierId: 'SUP',
      invoiceNumber: 'INV-1',
    })
    expect(parseLockKey('invoice:INV-1')).toEqual({ kind: 'invoice', recordId: 'INV-1' })
    expect(parseLockKey('delivery:D1')).toEqual({ kind: 'delivery', recordId: 'D1' })
    expect(parseLockKey('inventory:I1')).toEqual({ kind: 'inventory', recordId: 'I1' })
    expect(parseLockKey('task:T1')).toEqual({ kind: 'unknown', raw: 'task:T1' })
  })
})

describe('automation claim planning', () => {
  const now = new Date('2026-12-08T12:00:00.000Z')

  it('treats a row with no release/expiry as active', () => {
    expect(isClaimActive({ lockKey: 'invoice:INV-1' }, now)).toBe(true)
  })

  it('treats expired, released and soft-deleted rows as stale', () => {
    expect(isClaimActive({ lockKey: 'x', expiresAt: '2026-12-08T11:00:00.000Z' }, now)).toBe(false)
    expect(isClaimActive({ lockKey: 'x', releasedAt: '2026-12-08T11:00:00.000Z' }, now)).toBe(false)
    expect(isClaimActive({ lockKey: 'x', deletedAt: '2026-12-08T11:00:00.000Z' }, now)).toBe(false)
  })

  it('plans a claim when no row exists', () => {
    const plan = planClaim(null, { now, ttlMinutes: 30 })
    expect(plan.action).toBe('CLAIM')
    if (plan.action !== 'BLOCKED') {
      expect(plan.expiresAt.toISOString()).toBe('2026-12-08T12:30:00.000Z')
    }
  })

  it('blocks a live claim and reports the holder + expiry', () => {
    const plan = planClaim(
      {
        lockKey: 'invoice:INV-1',
        acquiredById: 'staff-1',
        expiresAt: '2026-12-08T13:00:00.000Z',
      },
      { now },
    )
    expect(plan).toMatchObject({
      action: 'BLOCKED',
      heldBy: 'staff-1',
      expiresAt: new Date('2026-12-08T13:00:00.000Z'),
    })
  })

  it('reclaims a stale or soft-deleted claim', () => {
    expect(
      planClaim({ lockKey: 'invoice:INV-1', expiresAt: '2026-12-08T11:00:00.000Z' }, { now }).action,
    ).toBe('RECLAIM')
    expect(planClaim({ lockKey: 'invoice:INV-1', deletedAt: '2026-12-01T00:00:00.000Z' }, { now }).action).toBe(
      'RECLAIM',
    )
  })

  it('falls back to the default TTL for an invalid override', () => {
    const expiresAt = claimExpiry(now, 0)
    expect(expiresAt.getTime() - now.getTime()).toBe(DEFAULT_CLAIM_TTL_MINUTES * 60_000)
  })
})
