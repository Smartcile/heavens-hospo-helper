/**
 * Moves a venue's legacy single Google Calendar / iCal URLs onto room feeds.
 *
 * Rooms used to be one implicit feed per venue (Venue.googleCalendarUrl +
 * Venue.icalFeedUrl). Each event space now has its own CalendarFeed row, so the
 * event roster can group imported events by room. This creates one feed per
 * importable URL (a multi-`src` Google embed expands to one feed per calendar)
 * and names it from the calendar id so the manager can rename it to the room.
 *
 * Idempotent: a venue that already has any live CalendarFeed row is skipped, a
 * venue with calendar import switched off (#254) is skipped, and the legacy
 * venue columns are left untouched (the sync still uses them as a fallback
 * while a venue has no feeds).
 *
 * Not wired into the boot entrypoint since #252 — kept correct for manual runs.
 *
 * Must run AFTER `prisma db push` (the new table is created by it).
 *
 *   npm run db:migrate-calendar-feeds
 */

import { prisma } from '../index'
import { planCalendarFeedMigration } from './calendar-feed-migration'

async function main() {
  const venues = await prisma.venue.findMany({
    where: { deletedAt: null },
    select: {
      id: true,
      name: true,
      googleCalendarUrl: true,
      icalFeedUrl: true,
      calendarImportEnabled: true,
    },
  })

  let created = 0
  let skipped = 0
  let disabled = 0

  for (const venue of venues) {
    const existing = await prisma.calendarFeed.count({
      where: { venueId: venue.id, deletedAt: null },
    })
    const rows = planCalendarFeedMigration({ ...venue, existingFeeds: existing })
    if (!rows) {
      if (!venue.calendarImportEnabled) disabled++
      else if (existing > 0) skipped++
      continue
    }

    let sortOrder = 0
    for (const row of rows) {
      await prisma.calendarFeed.create({
        data: { ...row, venueId: venue.id, sortOrder: sortOrder++ },
      })
      created++
    }
  }

  console.log(
    `[calendar-feeds] created ${created} feed(s) across ${venues.length} venue(s), ${skipped} already had feeds, ${disabled} with calendar import disabled`,
  )
}

main()
  .catch((e) => {
    console.error('[calendar-feeds] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
