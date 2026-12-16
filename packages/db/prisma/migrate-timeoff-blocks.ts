/**
 * One-off normalisation: legacy "time off + fully AVAILABLE" days become
 * all-day UNAVAILABLE (#266).
 *
 * The time-off flag used to be a pure label, so a day could be fully available
 * and still carry leave. The invariant is now "time off blocks at least some of
 * the day" (the blocked windows are the leave) and every new save enforces it;
 * this script cleans up the existing contradictions.
 *
 * Manual/dev-only — deliberately NOT wired into docker-entrypoint.sh. It
 * rewrites manager-approved evidence, so an operator chooses to run it; a boot
 * pass would re-run on every deploy.
 *
 * Behaviour: for every live `timeOff = true` row with no blocked time, set
 * all-day UNAVAILABLE (`segments = null`), KEEP the stored status, skip DECLINED
 * rows (the declined proposal is evidence of what was refused), and append one
 * SYSTEM AvailabilityComment per changed day. Each row is re-checked at write
 * time (`updateMany` on live + time off), so a row changed since the plan is
 * skipped with no comment. It never touches `previousState` / `declinedAt`
 * (#250). Idempotent: a normalised row blocks time, so a re-run plans nothing.
 *
 *   npm run db:migrate-timeoff-blocks
 */

import { prisma, Prisma } from '../index'
import {
  runTimeOffBlockNormalisation,
  type TimeOffBlockAction,
  type TimeOffBlockRow,
  type TimeOffBlockStore,
} from './timeoff-block-normalise'

const dateKeyOf = (row: Pick<TimeOffBlockRow, 'date'>) => row.date.toISOString().slice(0, 10)

const store: TimeOffBlockStore = {
  listRows: () => prisma.staffAvailability.findMany({
    where: { deletedAt: null, timeOff: true },
    select: {
      id: true,
      venueId: true,
      staffId: true,
      date: true,
      seriesId: true,
      type: true,
      isAllDay: true,
      startTime: true,
      endTime: true,
      segments: true,
      timeOff: true,
      status: true,
    },
  }),
  apply: async (action: TimeOffBlockAction) => {
    const changed = await prisma.$transaction(async (tx) => {
      // Re-check the planned conditions in the write itself: a manager may have
      // fixed or soft-deleted the day since the plan was made.
      const updated = await tx.staffAvailability.updateMany({
        where: { id: action.row.id, deletedAt: null, timeOff: true },
        data: {
          isAllDay: true,
          type: 'UNAVAILABLE',
          segments: Prisma.DbNull,
          startTime: null,
          endTime: null,
        },
      })
      if (updated.count === 0) return false
      // The audit comment is written only when the row actually changed.
      await tx.availabilityComment.create({
        data: {
          venueId: action.row.venueId,
          staffId: action.row.staffId,
          date: action.row.date,
          seriesId: action.row.seriesId,
          body: action.comment,
          source: 'SYSTEM',
        },
      })
      return true
    })
    const dateKey = dateKeyOf(action.row)
    console.log(changed
      ? `  · ${action.row.staffId} ${dateKey} — marked all-day UNAVAILABLE (status kept: ${action.row.status})`
      : `  · ${action.row.staffId} ${dateKey} — skipped (changed since planning)`)
    return changed
  },
}

async function main() {
  const runDateKey = new Date().toISOString().slice(0, 10)
  const result = await runTimeOffBlockNormalisation(store, runDateKey)
  console.log(
    `[timeoff-blocks] ${result.planned} fully available day(s) planned (run date ${runDateKey}) — ${result.normalised} normalised, ${result.skipped} skipped`,
  )
}

main()
  .catch((e) => {
    console.error('[timeoff-blocks] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
