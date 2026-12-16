import { describe, expect, it } from 'vitest'
import { LEDGER_CATEGORY_MAX_LENGTH, normaliseLedgerCategory } from '@/lib/ledger-category'

describe('normaliseLedgerCategory', () => {
  it('trims, collapses whitespace and uppercases', () => {
    expect(normaliseLedgerCategory('  bait   shop ')).toBe('BAIT SHOP')
    expect(normaliseLedgerCategory('Retail')).toBe('RETAIL')
  })

  it('returns null for blank or non-string values', () => {
    expect(normaliseLedgerCategory('')).toBeNull()
    expect(normaliseLedgerCategory('   ')).toBeNull()
    expect(normaliseLedgerCategory(null)).toBeNull()
    expect(normaliseLedgerCategory(undefined)).toBeNull()
    expect(normaliseLedgerCategory(42)).toBeNull()
  })

  it('caps the stored value at 80 characters', () => {
    const long = 'X'.repeat(LEDGER_CATEGORY_MAX_LENGTH + 25)
    expect(normaliseLedgerCategory(long)).toHaveLength(LEDGER_CATEGORY_MAX_LENGTH)
  })
})
