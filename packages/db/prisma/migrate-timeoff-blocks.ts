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
 * Behaviour: plan → log, then for every live `timeOff = true` row with no
 * blocked time set all-day UNAVAILABLE (`segments = null`), KEEP the stored
 * status, skip DECLINED rows (the declined proposal is evidence of what was
 * refused), and append one SYSTEM AvailabilityComment per changed day. It never
 * touches `previousState` / `declinedAt` (#250). Idempotent: a normalised row
 * blocks time, so a re-run plans nothing.
 *
 *   npm run db:migrate-timeoff-blocks
 */

import { prisma, Prisma } from '../index'
import { planTimeOffBlockNormalisation } from './timeoff-block-normalise'

async function main() {
  const runDateKey = new Date().toISOString().slice(0, 10)
  const rows = await prisma.staffAvailability.findMany({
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
  })

  const actions = planTimeOffBlockNormalisation(rows, runDateKey)
  console.log(
    `[timeoff-blocks] ${rows.length} live time-off row(s) — ${actions.length} fully available day(s) to normalise (run date ${runDateKey})`,
  )

  let changed = 0
  for (const action of actions) {
    const dateKey = action.row.date.toISOString().slice(0, 10)
    console.log(`  · ${action.row.staffId} ${dateKey} — marked all-day UNAVAILABLE (status kept: ${action.row.status})`)
    await prisma.$transaction(async (tx) => {
      await tx.staffAvailability.update({
        where: { id: action.row.id },
        data: {
          isAllDay: true,
          type: 'UNAVAILABLE',
          segments: Prisma.DbNull,
          startTime: null,
          endTime: null,
        },
      })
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
    })
    changed++
  }

  console.log(`[timeoff-blocks] done — ${changed} day(s) normalised`)
}

main()
  .catch((e) => {
    console.error('[timeoff-blocks] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
