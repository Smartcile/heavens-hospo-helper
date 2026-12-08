/**
 * Puts every venue-wide staff plate/request into one default StaffParkingArea.
 *
 * Must run AFTER `prisma db push` (the StaffParkingArea table and the nullable
 * `staffParkingAreaId` columns are created by it) and BEFORE the seed. Every
 * step re-checks its own state, so a half-finished run resumes on the next
 * boot and a manager's later MOVE is never reset.
 *
 *   npm run db:migrate-staff-parking-areas
 */

import { prisma } from '../index'
import {
  createStaffParkingAreaStore,
  runStaffParkingAreaMigration,
} from './staff-parking-areas-migration'

async function main() {
  const result = await runStaffParkingAreaMigration(createStaffParkingAreaStore(prisma))

  console.log(
    `[staff-parking-areas] processed ${result.venuesProcessed} venue(s); ` +
      `created ${result.areasCreated}, revived ${result.areasRevived}, ` +
      `assigned ${result.platesAssigned} plate(s) and ${result.requestsAssigned} request(s)`,
  )
}

main()
  .catch((e) => {
    console.error('[staff-parking-areas] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
