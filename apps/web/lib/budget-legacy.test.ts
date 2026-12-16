import { describe, it, expect } from 'vitest'
import {
  findLegacyAmountDifferences,
  LEGACY_AMOUNT_TOLERANCE,
  type LegacyDayLike,
} from '@/lib/budget-legacy'

const DAYS: LegacyDayLike[] = [
  { id: 'd1', isWorkingDay: true, pinnedAmount: null },
  { id: 'd2', isWorkingDay: true, pinnedAmount: null },
  { id: 'd3', isWorkingDay: false, pinnedAmount: null },
  { id: 'd4', isWorkingDay: true, pinnedAmount: 1000 },
]

const generated = new Map([
  ['d1', 2000],
  ['d2', 2000],
  ['d3', 0],
  ['d4', 1000],
])

describe('findLegacyAmountDifferences', () => {
  it('returns nothing without stored allocations', () => {
    expect(findLegacyAmountDifferences(DAYS, new Map(), generated)).toEqual([])
  })

  it('returns nothing when every saved amount matches the generator', () => {
    const stored = new Map([['d1', 2000], ['d2', 2000], ['d3', 0], ['d4', 1000]])
    expect(findLegacyAmountDifferences(DAYS, stored, generated)).toEqual([])
  })

  it('flags an open, unpinned day whose saved amount differs', () => {
    const stored = new Map([['d1', 12000], ['d2', 2000]])
    expect(findLegacyAmountDifferences(DAYS, stored, generated)).toEqual([
      { dayId: 'd1', storedAmount: 12000, generatedAmount: 2000 },
    ])
  })

  it('ignores closed days and pinned days', () => {
    const stored = new Map([['d3', 5000], ['d4', 9000]])
    expect(findLegacyAmountDifferences(DAYS, stored, generated)).toEqual([])
  })

  it('ignores days that have no stored allocation', () => {
    const stored = new Map([['d2', 2500]])
    expect(findLegacyAmountDifferences(DAYS, stored, generated).map((d) => d.dayId)).toEqual(['d2'])
  })

  it('uses a tiny tolerance so cents noise does not prompt', () => {
    const stored = new Map([['d1', 2000.004]])
    expect(findLegacyAmountDifferences(DAYS, stored, generated)).toEqual([])
    const justOver = new Map([['d1', 2000 + LEGACY_AMOUNT_TOLERANCE + 0.01]])
    expect(findLegacyAmountDifferences(DAYS, justOver, generated)).toHaveLength(1)
  })
})
