// Boot calendar-feed backfill — the decision logic, split from Prisma so it is
// testable.
//
// A venue's legacy single Google Calendar / iCal URLs used to become one
// CalendarFeed row per importable calendar. Two guards keep a manual run from
// undoing an admin's cleanup:
//   • a venue that already has any live feed is left alone (idempotent), and
//   • a venue with calendar import switched off (#254) never gets feeds at all.
// The legacy Venue columns are left untouched either way.

import { googleEmbedToIcal } from '../../../apps/web/lib/ical'

export interface CalendarFeedMigrationVenue {
  googleCalendarUrl: string | null
  icalFeedUrl: string | null
  calendarImportEnabled: boolean
  /** Live (non-deleted) CalendarFeed rows already present for the venue. */
  existingFeeds: number
}

export interface PlannedCalendarFeed {
  name: string
  url: string
  source: 'GOOGLE' | 'ICAL'
}

function suggestFeedName(url: string, index: number, total: number): string {
  const m = url.match(/\/ical\/([^/]+)\//i)
  if (m) {
    const id = decodeURIComponent(m[1])
    const local = id.split('@')[0]?.replace(/[^a-z0-9]+/gi, ' ').trim()
    if (local && local.length > 1) {
      const base = local.toUpperCase()
      return total > 1 ? `${base} ${index + 1}` : base
    }
  }
  return `ROOM ${index + 1}`
}

/** A venue's feed rows to create, or null when the venue must be skipped. */
export function planCalendarFeedMigration(
  venue: CalendarFeedMigrationVenue,
): PlannedCalendarFeed[] | null {
  if (!venue.calendarImportEnabled) return null
  if (venue.existingFeeds > 0) return null

  const rows: PlannedCalendarFeed[] = []

  const google = (venue.googleCalendarUrl ?? '').trim()
  if (google) {
    const urls = googleEmbedToIcal(google)
    urls.forEach((url, i) =>
      rows.push({ name: suggestFeedName(url, i, urls.length), url, source: 'GOOGLE' }),
    )
  }

  const ical = (venue.icalFeedUrl ?? '').trim()
  if (ical) {
    const url = ical.replace(/^webcal:\/\//i, 'https://')
    rows.push({ name: suggestFeedName(url, rows.length, rows.length + 1), url, source: 'ICAL' })
  }

  return rows.length > 0 ? rows : null
}
