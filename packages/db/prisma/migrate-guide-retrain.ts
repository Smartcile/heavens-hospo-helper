/**
 * Backfills `Guide.lastSignificantChangeAt` for guides a manager previously
 * flagged for retraining.
 *
 * Before #114 every save marked every completion stale (staleness was derived
 * from `Guide.updatedAt`), and the "Require re-training" checkbox bumped
 * `Guide.version` — but nothing read it. Now staleness is measured only against
 * `lastSignificantChangeAt`, which is stamped when retraining is SCHEDULED.
 *
 * A guide with `version > 1` was explicitly flagged at some point, so its last
 * update is the best available "significant change" stamp. Version-1 guides get
 * nothing, which is the intended behaviour: no significant change was ever
 * declared, so past completions stop showing a false STALE badge.
 *
 * Idempotent — only rows with `lastSignificantChangeAt IS NULL` are touched.
 *
 *   npm run db:migrate-guide-retrain
 */

import { prisma } from '../index'

async function main() {
  const guides = await prisma.guide.findMany({
    where: { version: { gt: 1 }, lastSignificantChangeAt: null },
    select: { id: true, version: true, updatedAt: true },
  })
  if (guides.length === 0) {
    console.log('[guide-retrain] nothing to backfill')
    return
  }

  let updated = 0
  for (const guide of guides) {
    // Conditional on the null stamp so a second boot (or a guide that has since
    // been scheduled properly) is never overwritten with an older timestamp.
    const result = await prisma.guide.updateMany({
      where: { id: guide.id, lastSignificantChangeAt: null },
      data: { lastSignificantChangeAt: guide.updatedAt },
    })
    updated += result.count
  }

  console.log(`[guide-retrain] stamped ${updated} guide(s) as significant (${guides.length} candidates)`)
}

main()
  .catch((e) => {
    console.error('[guide-retrain] failed:', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
