// Financial / budget ledger classification on a product (#465).
//
// A single free-text label ("BAIT", "RETAIL") stored trimmed/UPPERCASE with
// whitespace collapsed and capped at 80 characters. Pure and Prisma-free so the
// product routes, editors and the sales rollup agree on one rule.

export const LEDGER_CATEGORY_MAX_LENGTH = 80

/** Trim, collapse whitespace, UPPERCASE and cap. Blank/non-string becomes null. */
export function normaliseLedgerCategory(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/\s+/g, ' ').trim().toUpperCase()
  if (!cleaned) return null
  return cleaned.slice(0, LEDGER_CATEGORY_MAX_LENGTH)
}
