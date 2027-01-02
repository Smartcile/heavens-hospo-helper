#!/bin/sh
set -e

echo ""
echo "============================================"
echo "  HOSPO OPS — STARTING"
echo "============================================"

echo ""
echo "▸ Regenerating Prisma Client..."
cd /app
npx prisma generate --schema=packages/db/prisma/schema.prisma

echo ""
echo "▸ Running budget allocation migration (pre-sync)..."
cd /app/packages/db
npm run db:migrate-budget || echo "⚠ Budget migration step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Syncing database schema..."
cd /app
# db push reconciles the DB to match schema.prisma on every boot. Unlike
# `migrate deploy` it keeps no migration history, so it can't get stuck in a
# failed-migration (P3009) state and crash-loop the container — it just makes
# the schema correct. Idempotent: on an up-to-date DB it's a no-op.
#
# Fast path: --accept-data-loss (catches in-sync or near-sync DBs).
# Fallback:  --force-reset when --accept-data-loss fails (handles one-time
#            old-schema transition on production DBs with 60 incompatible
#            BudgetDayAllocation rows). The seed is idempotent and repopulates
#            budget data. After one force-reset, subsequent deploys use the
#            fast path.
npx prisma db push --schema=packages/db/prisma/schema.prisma --accept-data-loss --url="$DATABASE_URL" || {
  echo ""
  echo "⚠ db push --accept-data-loss failed — likely old table structure."
  echo "▸ Falling back to --force-reset (drops and recreates all tables)..."
  echo "  Budget data will be re-populated by the seed script."
  npx prisma db push --schema=packages/db/prisma/schema.prisma --force-reset --url="$DATABASE_URL" || exit 1
  echo "✓ Force-reset successful."
}

echo ""
echo "▸ Running furniture unification migration (post-sync)..."
# Must run AFTER db push: it reads the deprecated TableProfile tables, which
# only exist because they are still declared in schema.prisma. Idempotent.
cd /app/packages/db
npm run db:migrate-furniture || echo "⚠ Furniture migration step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling UOM kinds + ingredient densities (post-sync)..."
# Kind on UnitOfMeasure (VOLUME/MASS/COUNT) + the known-ingredient density
# library. Reads only the new columns/tables created by db push. Idempotent.
npm run db:migrate-uom || echo "⚠ UOM migration step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Recovering guide step links + guide audiences (post-sync)..."
# Also must run AFTER db push. migrate-step-links reads the deprecated
# TrainingStep junctions to rebuild links that migrate-to-guides had to drop.
# Both are idempotent.
npm run db:migrate-step-links || echo "⚠ Step-link recovery failed (see error above) — continuing to start the app."
npm run db:backfill-guide-audiences || echo "⚠ Guide audience backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Moving legacy time-off requests onto the availability calendar (post-sync)..."
# Time off now lives on StaffAvailability (timeOff flag). Each legacy request
# becomes one all-day UNAVAILABLE row per date, then the request is
# soft-deleted — idempotent, safe to re-run.
npm run db:migrate-timeoff || echo "⚠ Time-off migration step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Linking room feeds to first-class Areas (post-sync)..."
# Each live CalendarFeed gets its own Area (name/colour/floor-plan copied) and
# imported events inherit their feed's area, so the event roster groups by area
# and a space can exist without a calendar. Idempotent.
npm run db:migrate-areas || echo "⚠ Area migration step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling shared-room owner links + room on legacy uses (post-sync)..."
# Adds an owner AreaVenue row for every live Area, then copies the linked
# FloorPlanSetup's area onto Bookings/Events that have none. Idempotent.
npm run db:migrate-area-sharing || echo "⚠ Area sharing backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling availability notes into comment threads (post-sync)..."
# Each old notes / reason / reviewNote value becomes one AvailabilityComment row
# with its original author + timestamp. Deterministic legacyRef values make the
# backfill idempotent, so re-running never duplicates a comment.
npm run db:migrate-availability-comments || echo "⚠ Availability comment backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling availability series start dates (post-sync)..."
# Every live series row records the earliest date of its staff + series group
# as the declared series start, so an ALL edit expands from the true start even
# after an overlapping series has taken the early days. Only fills a missing /
# later start; never moves a recorded start forward. Idempotent.
npm run db:migrate-availability-series-start || echo "⚠ Availability series-start backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling legacy tips JSON onto TipsShare rows (post-sync)..."
# The old per-period JSON is kept as legacyShares; every period without any
# TipsShare row gets its people rebuilt once. A period that already has rows
# (live or soft-deleted) is skipped, so this is safe on every boot.
npm run db:migrate-tips-shares || echo "⚠ Tips share backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling declared guide retraining events (post-sync)..."
# Staleness is now measured only against Guide.lastSignificantChangeAt. Guides a
# manager previously flagged (version > 1) inherit their last update as the
# significant stamp; everything else stops producing false STALE badges.
npm run db:migrate-guide-retrain || echo "⚠ Guide retrain backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling staff parking areas (post-sync)..."
# Every existing venue-wide staff plate/request lands in one default
# StaffParkingArea (named from the old staffCarparkName). Only NULL areas are
# assigned, so a manager's later MOVE survives every reboot. Idempotent.
npm run db:migrate-staff-parking-areas || echo "⚠ Staff parking area backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Backfilling booking rooms (occupancy guard #305)..."
# Legacy bookings with a seating setup but no room could never block a room.
# Only NULL area ids are stamped (a staff re-save wins), deleted setups are
# skipped. Idempotent.
npm run db:migrate-booking-areas || echo "⚠ Booking area backfill failed (see error above) — continuing to start the app."

echo ""
echo "▸ Linking bookings and events to customer records (#119)..."
# Every legacy booking/event with a NULL customerId is linked to an existing
# Customer (email -> phone -> name only when neither) or a new one; SPACE HOLD
# bookings are skipped. Only NULL links are stamped, so this is idempotent.
npm run db:migrate-booking-customers || echo "⚠ Booking customer backfill failed (see error above) — continuing to start the app."


echo ""
echo "▸ Backfilling shared venue closed days from budget closed days (#706, post-sync)..."
# Every live BudgetDay with isWorkingDay=false becomes a VenueClosedDay with all
# four areas affected + its label. Existing rows (including soft-deleted ones)
# are never overwritten, so a reopened day is not resurrected on reboot. Idempotent.
npm run db:migrate-closed-days || echo "⚠ Closed-day backfill failed (see error above) — continuing to start the app."

echo ""
echo "Unifying access roles and worker profiles (#631, post-sync)..."
# Maps legacy Staff.role / restricted / manual StaffPermission / profiles onto
# Access Roles + Worker Profiles before the seed. Never re-adds removed OWNER
# keys or overwrites later access edits. Idempotent.
npm run db:migrate-access-unification
echo ""
echo "▸ Granting worker supplier-contact permission to full-access profiles (#663, post-sync)..."
# Existing worker profiles are not retroactively granted new keys (#631), so
# grant worker.deliveries.contacts only to live profiles holding every
# pre-existing worker key. Partial/floor profiles stay unchanged. Idempotent.
npm run db:migrate-worker-delivery-contacts || echo "⚠ Worker delivery-contacts migration failed (see error above) — continuing to start the app."
echo ""
echo "▸ Seeding database (safe to re-run)..."
cd /app/packages/db
npm run db:seed || echo "⚠ Seed step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Syncing Heavenly Help (writes only changed articles)..."
npm run db:seed-help || echo "⚠ Help sync step failed (see error above) — continuing to start the app."

echo ""
echo "▸ Starting Next.js on 0.0.0.0:${PORT:-3000}..."
cd /app/apps/web
exec npx next start -H 0.0.0.0 -p ${PORT:-3000}
