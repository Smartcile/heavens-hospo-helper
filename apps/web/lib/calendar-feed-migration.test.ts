import { describe, it, expect } from 'vitest'
import {
  planCalendarFeedMigration,
  type CalendarFeedMigrationVenue,
} from '../../../packages/db/prisma/calendar-feed-migration'

function venue(over: Partial<CalendarFeedMigrationVenue> = {}): CalendarFeedMigrationVenue {
  return {
    googleCalendarUrl: null,
    icalFeedUrl: null,
    calendarImportEnabled: true,
    existingFeeds: 0,
    ...over,
  }
}

const GOOGLE_EMBED =
  'https://calendar.google.com/calendar/embed?src=one%40group.calendar.google.com&src=two%40group.calendar.google.com'

describe('planCalendarFeedMigration', () => {
  it('skips a venue with calendar import disabled even with legacy links and zero feeds', () => {
    expect(
      planCalendarFeedMigration(
        venue({
          calendarImportEnabled: false,
          googleCalendarUrl: GOOGLE_EMBED,
          icalFeedUrl: 'https://example.com/legacy.ics',
        }),
      ),
    ).toBeNull()
  })

  it('skips a venue that already has live feeds', () => {
    expect(
      planCalendarFeedMigration(venue({ googleCalendarUrl: GOOGLE_EMBED, existingFeeds: 2 })),
    ).toBeNull()
  })

  it('expands a Google embed into one feed per calendar', () => {
    const rows = planCalendarFeedMigration(venue({ googleCalendarUrl: GOOGLE_EMBED }))
    expect(rows).toHaveLength(2)
    expect(rows?.every((r) => r.source === 'GOOGLE')).toBe(true)
    expect(rows?.map((r) => r.name)).toEqual(['ONE 1', 'TWO 2'])
  })

  it('turns a webcal iCal link into an https feed', () => {
    const rows = planCalendarFeedMigration(venue({ icalFeedUrl: ' webcal://example.com/feed.ics ' }))
    expect(rows).toEqual([{ name: 'ROOM 1', url: 'https://example.com/feed.ics', source: 'ICAL' }])
  })

  it('skips a venue with no importable links', () => {
    expect(planCalendarFeedMigration(venue())).toBeNull()
  })
})
