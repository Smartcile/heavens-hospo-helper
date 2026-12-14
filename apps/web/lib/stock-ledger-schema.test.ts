import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Schema sanity for the #116 Phase 0 ledger. It is additive by design, so this
// locks the shape P1 will write against: three models, two enums, the unique
// idempotency key, the signed Float movement + balance cache, and the relation
// fields on Venue / InventoryItem.

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCHEMA = readFileSync(
  join(WEB_ROOT, '..', '..', 'packages', 'db', 'prisma', 'schema.prisma'),
  'utf8',
)

function block(kind: 'model' | 'enum', name: string): string {
  const match = SCHEMA.match(new RegExp(`${kind} ${name} \\{([\\s\\S]*?)\\n\\}`))
  if (!match) throw new Error(`${kind} ${name} not found in schema.prisma`)
  return match[1]
}

describe('stock ledger schema (#116 Phase 0)', () => {
  it('declares the posting source and status enums', () => {
    const sources = block('enum', 'StockPostingSource')
    for (const source of [
      'ORDER',
      'SWIFTPOS_SALES',
      'STOCKTAKE',
      'RECEIPT',
      'WASTE',
      'MANUAL',
      'REVERSAL',
    ]) {
      expect(sources).toContain(source)
    }
    const status = block('enum', 'StockPostingStatus')
    expect(status).toContain('POSTED')
    expect(status).toContain('REVERSED')
  })

  it('gives StockPosting a unique idempotency key, a soft delete and its relations', () => {
    const posting = block('model', 'StockPosting')
    expect(posting).toMatch(/idempotencyKey\s+String\s+@unique/)
    expect(posting).toMatch(/reversesId\s+String\?\s+@unique/)
    expect(posting).toMatch(/source\s+StockPostingSource/)
    expect(posting).toMatch(/status\s+StockPostingStatus\s+@default\(POSTED\)/)
    expect(posting).toMatch(/postedAt\s+DateTime\s+@default\(now\(\)\)/)
    expect(posting).toMatch(/deletedAt\s+DateTime\?/)
    expect(posting).toMatch(/movements\s+StockMovement\[\]/)
    expect(posting).toMatch(/@@index\(\[venueId, status\]\)/)
    expect(posting).toMatch(/@@index\(\[sourceId\]\)/)
  })

  it('stores a SIGNED Float movement in the canonical unit with the balance after', () => {
    const movement = block('model', 'StockMovement')
    expect(movement).toMatch(/postingId\s+String/)
    expect(movement).toMatch(/inventoryItemId\s+String/)
    // Float, not Int — a 350 g deduction cannot live in an Int column.
    expect(movement).toMatch(/qty\s+Float/)
    expect(movement).toMatch(/unit\s+String\?/)
    expect(movement).toMatch(/balanceAfter\s+Float/)
    expect(movement).toMatch(/@@index\(\[postingId\]\)/)
    expect(movement).toMatch(/@@index\(\[inventoryItemId, createdAt\]\)/)
  })

  it('keeps one balance row per inventory item', () => {
    const balance = block('model', 'StockBalance')
    expect(balance).toMatch(/inventoryItemId\s+String\s+@unique/)
    expect(balance).toMatch(/qty\s+Float\s+@default\(0\)/)
    expect(balance).toMatch(/lastPostingId\s+String\?/)
    expect(balance).toMatch(/@@index\(\[updatedAt\]\)/)
  })

  it('wires the relation fields on Venue and InventoryItem', () => {
    expect(block('model', 'Venue')).toMatch(/stockPostings\s+StockPosting\[\]/)
    const item = block('model', 'InventoryItem')
    expect(item).toMatch(/stockMovements\s+StockMovement\[\]/)
    expect(item).toMatch(/stockBalance\s+StockBalance\?/)
  })

  it('leaves totalQty as the physical-count field (never a ledger quantity)', () => {
    expect(block('model', 'InventoryItem')).toMatch(/totalQty\s+Int\s+@default\(0\)/)
    expect(block('model', 'StockMovement')).not.toContain('totalQty')
    expect(block('model', 'StockBalance')).not.toContain('totalQty')
    expect(block('model', 'StockPosting')).not.toContain('totalQty')
  })
})
