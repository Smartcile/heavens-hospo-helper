/**
 * Backfills `StaffAvailability.seriesStartDate` (#264).
 *
 * Every live row that carries a `seriesId` gets the earliest date of its
 * staff + series group recorded as the series start. This is what lets an ALL
 * series edit expand from the true start after an overlapping series has taken
 * the early rows, instead of inferring the start from whatever still remains.
 *
 * Idempotent: a recorded start earlier than the earliest live row is never
 * moved forward, so running on every boot is safe.
 *
 * Must run AFTER `prisma db push` (it creates the column).
 *
 *   npm run db:migrate-availability-series-start
 */

import { prisma } from '../index'
import { availabilityDateKey } from './availability-comment-backfill'
import { runSeriesStartBackfill } from './availability-series-migrate'

async function main() {
  const result = await runSeriesStartBackfill({
    listRows: async () => {
      const rows = await prisma.staffAvailability.findMany({
        where: { deletedAt: null, seriesId: { not: null } },
        select: { id: true, staffId: true, seriesId: true, date: true, seriesStartDate: true },
      })
      return rows.map((row) => ({
        id: row.id,
        staffId: row.staffId,
        seriesId: row.seriesId as string,
        date: availabilityDateKey(row.date),
        seriesStartDate: row.seriesStartDate ? availabilityDateKey(row.seriesStartDate) : null,
      }))
    },
    updateGroup: async (update) => {
      const result = await prisma.staffAvailability.updateMany({
        where: { id: { in: update.rowIds }, seriesId: update.seriesId, deletedAt: null },
        data: { seriesStartDate: new Date(`${update.startDate}T00:00:00.000Z`) },
      })
      return result.count
    },
  })

  console.log(
    `[availability-series-start] backfilled ${result.groups} series group(s), ${result.rows} row(s)`,
  )
}

main()
  .catch((e) => {
    console.error('[availability-series-start] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
