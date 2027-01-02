import { describe, expect, it } from 'vitest'
import {
  planClosedDayMigration,
  runClosedDayMigration,
  type ClosedDayMigrationBudgetRow,
  type ClosedDayMigrationStore,
  type PlannedVenueClosedDay,
} from '../../../packages/db/prisma/closed-day-migration'

function budgetRow(over: Partial<ClosedDayMigrationBudgetRow> = {}): ClosedDayMigrationBudgetRow {
  return {
    venueId: 'v1',
    date: new Date('2026-12-25T00:00:00.000Z'),
    label: ' christmas day ',
    isWorkingDay: false,
    periodDeletedAt: null,
    ...over,
  }
}

describe('planClosedDayMigration', () => {
  it('maps live closed budget days to all-areas closures with a normalised label', () => {
    const planned = planClosedDayMigration([budgetRow()])
    expect(planned).toEqual([
      { venueId: 'v1', date: new Date('2026-12-25T00:00:00.000Z'), label: 'CHRISTMAS DAY' },
    ])
  })

  it('skips open days and deleted budget periods', () => {
    const planned = planClosedDayMigration([
      budgetRow({ isWorkingDay: true }),
      budgetRow({ date: '2026-12-26', periodDeletedAt: new Date('2026-12-01T00:00:00.000Z') }),
    ])
    expect(planned).toEqual([])
  })

  it('dedupes by venue + date across budget periods and keeps the first label', () => {
    const planned = planClosedDayMigration([
      budgetRow({ venueId: 'v2', date: '2026-12-25', label: null }),
      budgetRow({ venueId: 'v1', date: '2026-12-25', label: 'christmas' }),
      budgetRow({ venueId: 'v1', date: '2026-12-25', label: 'DUPLICATE' }),
      budgetRow({ venueId: 'v1', date: '2026-12-24', label: null }),
      budgetRow({ venueId: 'v1', date: '2026-12-24', label: '  eve  ' }),
    ])
    expect(planned).toEqual([
      { venueId: 'v1', date: new Date('2026-12-24T00:00:00.000Z'), label: 'EVE' },
      { venueId: 'v1', date: new Date('2026-12-25T00:00:00.000Z'), label: 'CHRISTMAS' },
      { venueId: 'v2', date: new Date('2026-12-25T00:00:00.000Z'), label: null },
    ])
  })

  it('caps labels at 80 characters and skips invalid dates', () => {
    const planned = planClosedDayMigration([
      budgetRow({ label: 'x'.repeat(100) }),
      budgetRow({ date: 'not-a-date' }),
    ])
    expect(planned).toHaveLength(1)
    expect(planned[0].label).toHaveLength(80)
  })
})

describe('runClosedDayMigration', () => {
  it('never overwrites or resurrects an existing or soft-deleted closure', async () => {
    const rows = new Map<string, { label: string | null; deletedAt: Date | null }>()
    rows.set('v1|2026-12-25', { label: 'OLD LABEL', deletedAt: new Date('2026-12-01T00:00:00.000Z') })
    rows.set('v1|2026-12-24', { label: 'LIVE CUSTOM', deletedAt: null })

    const inserted: PlannedVenueClosedDay[] = []
    const store: ClosedDayMigrationStore = {
      listClosedBudgetDays: async () => [
        budgetRow({ date: '2026-12-24', label: 'EVE' }),
        budgetRow({ date: '2026-12-25', label: 'CHRISTMAS' }),
        budgetRow({ date: '2026-12-26', label: 'BOXING' }),
      ],
      insertClosedDayIfMissing: async (row) => {
        const key = `${row.venueId}|${row.date.toISOString().slice(0, 10)}`
        // Mirrors `upsert ... update: {}` — an existing (even deleted) row wins.
        if (rows.has(key)) return
        rows.set(key, { label: row.label, deletedAt: null })
        inserted.push(row)
      },
    }

    const result = await runClosedDayMigration(store)
    expect(result).toEqual({ scanned: 3, planned: 3 })
    expect(inserted.map((r) => r.date.toISOString().slice(0, 10))).toEqual(['2026-12-26'])
    expect(rows.get('v1|2026-12-25')).toEqual({
      label: 'OLD LABEL',
      deletedAt: new Date('2026-12-01T00:00:00.000Z'),
    })
    expect(rows.get('v1|2026-12-24')?.label).toBe('LIVE CUSTOM')
    expect(rows.get('v1|2026-12-26')?.label).toBe('BOXING')
  })
})
