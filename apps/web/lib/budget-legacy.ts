// Legacy budget amounts prompt (#295). The pre-pin grid let a manager type any
// per-day REVENUE, stored as a BudgetDayAllocation with no BudgetDay.pinnedAmount.
// Regenerating from weights would silently replace those rows, so on load the
// page compares each saved amount with what the generator now produces and asks
// KEEP AS PINS or REGENERATE. Pure and client-safe so it can be unit tested.

export const LEGACY_AMOUNT_TOLERANCE = 0.005

export interface LegacyDayLike {
  id: string
  isWorkingDay: boolean
  pinnedAmount: number | null
}

export interface LegacyAmountDifference {
  dayId: string
  storedAmount: number
  generatedAmount: number
}

/**
 * Days whose saved REVENUE differs from the regenerated amount by more than
 * `LEGACY_AMOUNT_TOLERANCE`.
 *
 * Closed days are ignored (they are always $0 and get zeroed on save), pinned
 * days are ignored (the pin is an explicit, current choice), and days with no
 * stored allocation are skipped — an empty month never prompts.
 */
export function findLegacyAmountDifferences(
  days: LegacyDayLike[],
  storedRevenue: Map<string, number>,
  generatedRevenue: Map<string, number>,
): LegacyAmountDifference[] {
  if (storedRevenue.size === 0) return []
  const differences: LegacyAmountDifference[] = []
  for (const day of days) {
    if (!day.isWorkingDay || day.pinnedAmount != null) continue
    const stored = storedRevenue.get(day.id)
    if (stored === undefined) continue
    const generated = generatedRevenue.get(day.id) ?? 0
    if (Math.abs(stored - generated) > LEGACY_AMOUNT_TOLERANCE) {
      differences.push({ dayId: day.id, storedAmount: stored, generatedAmount: generated })
    }
  }
  return differences
}
