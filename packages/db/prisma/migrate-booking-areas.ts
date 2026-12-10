/**
 * Stamps `Booking.areaId` from the booking's seating setup for legacy rows
 * (#305). Must run AFTER `prisma db push` and BEFORE the seed. Idempotent:
 * only NULL area ids are touched, so a later staff edit/re-save wins.
 *
 *   npm run db:migrate-booking-areas
 */

import { prisma } from '../index'
import { createBookingAreaStore, runBookingAreaMigration } from './booking-area-migration'

async function main() {
  const result = await runBookingAreaMigration(createBookingAreaStore(prisma))

  console.log(
    `[booking-areas] scanned ${result.scanned} booking(s); assigned ${result.assigned}; ` +
      `skipped ${result.skippedNoSetup} without setup, ${result.skippedDeletedSetup} with a deleted/missing setup, ` +
      `${result.skippedNoArea} with a setup that has no room`,
  )
}

main()
  .catch((e) => {
    console.error('[booking-areas] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
