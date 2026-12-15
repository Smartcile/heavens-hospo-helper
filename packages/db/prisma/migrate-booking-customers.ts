/**
 * Links legacy bookings and events to Customer records (#119). Must run AFTER
 * `prisma db push` and BEFORE the seed. Idempotent: only NULL customer ids are
 * listed and stamped, so a later manager link/edit wins.
 *
 *   npm run db:migrate-booking-customers
 */

import { prisma } from '../index'
import { createBookingCustomerStore, runBookingCustomerMigration } from './booking-customer-migration'

async function main() {
  const result = await runBookingCustomerMigration(createBookingCustomerStore(prisma))

  console.log(
    `[booking-customers] scanned ${result.scannedBookings} booking(s), ${result.scannedEvents} event(s); ` +
      `linked ${result.linkedBookings} booking(s), ${result.linkedEvents} event(s); ` +
      `created ${result.createdCustomers} customer(s); ` +
      `skipped ${result.skippedHolds} hold(s), ${result.skippedNoContact} without contact`,
  )
}

main()
  .catch((e) => {
    console.error('[booking-customers] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
