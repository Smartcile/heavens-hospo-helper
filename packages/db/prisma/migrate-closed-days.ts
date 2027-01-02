/**
 * Boot backfill: turns live budget closed days (`BudgetDay.isWorkingDay=false`)
 * into shared `VenueClosedDay` rows (#706).
 *
 * Runs AFTER `prisma db push` and BEFORE the seed. Idempotent: only missing
 * (venueId, date) rows are inserted; `upsert` uses `update: {}` so an existing
 * row — including a soft-deleted (reopened) one — is never overwritten or
 * resurrected on later boots.
 *
 *   npm run db:migrate-closed-days
 */

import { prisma } from '../index'
import {
  runClosedDayMigration,
  type ClosedDayMigrationStore,
} from './closed-day-migration'

async function main() {
  const store: ClosedDayMigrationStore = {
    async listClosedBudgetDays() {
      const rows = await prisma.budgetDay.findMany({
        where: {
          isWorkingDay: false,
          period: { deletedAt: null },
        },
        select: {
          date: true,
          label: true,
          isWorkingDay: true,
          period: { select: { venueId: true, deletedAt: true } },
        },
      })
      return rows.map((row) => ({
        venueId: row.period.venueId,
        date: row.date,
        label: row.label,
        isWorkingDay: row.isWorkingDay,
        periodDeletedAt: row.period.deletedAt,
      }))
    },
    async insertClosedDayIfMissing(row) {
      await prisma.venueClosedDay.upsert({
        where: { venueId_date: { venueId: row.venueId, date: row.date } },
        update: {},
        create: {
          venueId: row.venueId,
          date: row.date,
          label: row.label,
          affectsTasks: true,
          affectsCalendar: true,
          affectsRoster: true,
          affectsBudget: true,
        },
      })
    },
  }

  const result = await runClosedDayMigration(store)
  console.log(
    `[closed-days] scanned ${result.scanned} closed budget day(s); seeded up to ${result.planned} venue closure(s) (existing rows never overwritten)`,
  )
}

main()
  .catch((e) => {
    console.error('[closed-days] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
