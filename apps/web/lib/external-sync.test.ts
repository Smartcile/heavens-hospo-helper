import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockVenueFindFirst, mockVenueFindMany, mockFeedFindMany, mockFeedUpdate, mockEventUpsert, mockEventSweep, mockVenueUpdate, mockFetchIcs, mockFeedsForVenue } =
  vi.hoisted(() => ({
    mockVenueFindFirst: vi.fn(),
    mockVenueFindMany: vi.fn(),
    mockFeedFindMany: vi.fn(),
    mockFeedUpdate: vi.fn(),
    mockEventUpsert: vi.fn(),
    mockEventSweep: vi.fn(),
    mockVenueUpdate: vi.fn(),
    mockFetchIcs: vi.fn(),
    mockFeedsForVenue: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { findFirst: mockVenueFindFirst, findMany: mockVenueFindMany, update: mockVenueUpdate },
    calendarFeed: { findMany: mockFeedFindMany, update: mockFeedUpdate },
    calendarEvent: { upsert: mockEventUpsert, updateMany: mockEventSweep },
  },
}))

vi.mock('@/lib/ical', () => ({
  feedsForVenue: mockFeedsForVenue,
  fetchAndParseIcs: mockFetchIcs,
}))

import { syncVenueCalendar, syncAllVenues } from '@/lib/external-sync'

describe('external-sync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFeedFindMany.mockResolvedValue([])
    mockEventUpsert.mockResolvedValue({})
    mockEventSweep.mockResolvedValue({ count: 0 })
    mockFeedUpdate.mockResolvedValue({})
    mockVenueUpdate.mockResolvedValue({})
    mockVenueFindMany.mockResolvedValue([])
    mockFetchIcs.mockResolvedValue([])
    mockFeedsForVenue.mockReturnValue([])
  })

  describe('syncVenueCalendar', () => {
    it('returns error when venue not found', async () => {
      mockVenueFindFirst.mockResolvedValue(null)
      const result = await syncVenueCalendar('unknown')
      expect(result.ok).toBe(false)
      expect(result.errors).toContain('VENUE NOT FOUND')
    })

    it('returns early when no importable feeds', async () => {
      mockVenueFindFirst.mockResolvedValue({
        id: 'v1',
        calendarImportEnabled: true,
        googleCalendarUrl: null,
        icalFeedUrl: null,
      })
      const result = await syncVenueCalendar('v1')
      expect(result.ok).toBe(true)
      expect(result.imported).toBe(0)
      expect(result.message).toBe('NO IMPORTABLE FEEDS')
    })

    it('returns early when venue has empty feed URLs', async () => {
      mockVenueFindFirst.mockResolvedValue({
        id: 'v1',
        calendarImportEnabled: true,
        googleCalendarUrl: '',
        icalFeedUrl: '',
      })
      const result = await syncVenueCalendar('v1')
      expect(result.message).toBe('NO IMPORTABLE FEEDS')
    })

    it('imports room feed events, links them to the feed and its floor plan, then sweeps stale ones', async () => {
      mockVenueFindFirst.mockResolvedValue({ id: 'v1', calendarImportEnabled: true, googleCalendarUrl: null, icalFeedUrl: null })
      mockFeedFindMany.mockResolvedValue([
        {
          id: 'feed-1',
          name: 'TE KAWAU ROOM',
          source: 'ICAL',
          url: 'https://example.com/room.ics',
          floorPlan: { slug: 'te-kawau', name: 'TE KAWAU ROOM' },
        },
      ])
      mockFetchIcs.mockResolvedValue([
        {
          uid: 'ev-1',
          title: 'town hall',
          description: null,
          location: 'Te Kawau Room',
          startsAt: new Date('2025-11-15T09:00:00Z'),
          endsAt: new Date('2025-11-15T17:00:00Z'),
          allDay: false,
        },
      ])
      mockEventSweep.mockResolvedValue({ count: 2 })

      const result = await syncVenueCalendar('v1')

      expect(result.ok).toBe(true)
      expect(result.imported).toBe(1)
      expect(result.removed).toBe(2)
      expect(mockEventUpsert).toHaveBeenCalledTimes(1)
      const call = mockEventUpsert.mock.calls[0][0]
      expect(call.create.title).toBe('TOWN HALL')
      expect(call.create.feedId).toBe('feed-1')
      expect(call.create.floorPlanSlug).toBe('te-kawau')
      expect(mockFeedUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'feed-1' } }),
      )
      expect(mockVenueUpdate).toHaveBeenCalled()
    })

    it('stamps the feed’s room on imported events (create + update-if-null)', async () => {
      mockVenueFindFirst.mockResolvedValue({ id: 'v1', calendarImportEnabled: true, googleCalendarUrl: null, icalFeedUrl: null })
      mockFeedFindMany.mockResolvedValue([
        {
          id: 'feed-1',
          areaId: 'area-1',
          name: 'TE KAWAU ROOM',
          source: 'ICAL',
          url: 'https://example.com/room.ics',
          floorPlan: null,
        },
      ])
      mockFetchIcs.mockResolvedValue([
        {
          uid: 'ev-1',
          title: 'town hall',
          description: null,
          location: null,
          startsAt: new Date('2025-11-15T09:00:00Z'),
          endsAt: new Date('2025-11-15T17:00:00Z'),
          allDay: false,
        },
      ])

      await syncVenueCalendar('v1')

      expect(mockEventUpsert.mock.calls[0][0].create.areaId).toBe('area-1')
      expect(mockEventSweep).toHaveBeenNthCalledWith(1, {
        where: { venueId: 'v1', source: 'ICAL', uid: 'ev-1', areaId: null },
        data: { areaId: 'area-1' },
      })
    })

    it('keeps other feeds intact when one room feed fails', async () => {
      mockVenueFindFirst.mockResolvedValue({ id: 'v1', calendarImportEnabled: true, googleCalendarUrl: null, icalFeedUrl: null })
      mockFeedFindMany.mockResolvedValue([
        { id: 'feed-1', name: 'ROOM A', source: 'ICAL', url: 'https://example.com/a.ics', floorPlan: null },
        { id: 'feed-2', name: 'ROOM B', source: 'ICAL', url: 'https://example.com/b.ics', floorPlan: null },
      ])
      mockFetchIcs.mockRejectedValueOnce(new Error('HTTP 500')).mockResolvedValueOnce([])

      const result = await syncVenueCalendar('v1')

      expect(result.ok).toBe(true)
      expect(result.errors[0]).toContain('ROOM A')
      expect(mockEventSweep).toHaveBeenCalledTimes(1)
      expect(mockEventSweep.mock.calls[0][0].where.feedId).toBe('feed-2')
    })

    it('imports nothing for a venue with calendar import disabled, even with a legacy link', async () => {
      mockVenueFindFirst.mockResolvedValue({
        id: 'v1',
        calendarImportEnabled: false,
        googleCalendarUrl: 'https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com',
        icalFeedUrl: 'https://example.com/legacy.ics',
      })
      // The legacy fallback would normally produce feeds — the gate must win.
      mockFeedsForVenue.mockReturnValue([
        { source: 'GOOGLE', url: 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/public/basic.ics' },
        { source: 'ICAL', url: 'https://example.com/legacy.ics' },
      ])

      const result = await syncVenueCalendar('v1')

      expect(result.ok).toBe(true)
      expect(result.imported).toBe(0)
      expect(result.removed).toBe(0)
      expect(result.message).toBe('NO IMPORTABLE FEEDS')
      expect(mockFeedFindMany).not.toHaveBeenCalled()
      expect(mockFeedsForVenue).not.toHaveBeenCalled()
      expect(mockFetchIcs).not.toHaveBeenCalled()
      expect(mockEventUpsert).not.toHaveBeenCalled()
      expect(mockEventSweep).not.toHaveBeenCalled()
      // Existing events are left alone and the last-sync stamp is untouched.
      expect(mockVenueUpdate).not.toHaveBeenCalled()
    })

    it('still imports from the legacy links when calendar import is enabled', async () => {
      mockVenueFindFirst.mockResolvedValue({
        id: 'v1',
        calendarImportEnabled: true,
        googleCalendarUrl: 'https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com',
        icalFeedUrl: 'https://example.com/legacy.ics',
      })
      mockFeedsForVenue.mockReturnValue([{ source: 'ICAL', url: 'https://example.com/legacy.ics' }])
      mockFetchIcs.mockResolvedValue([
        {
          uid: 'ev-1',
          title: 'legacy event',
          description: null,
          location: null,
          startsAt: new Date('2025-11-15T09:00:00Z'),
          endsAt: new Date('2025-11-15T17:00:00Z'),
          allDay: false,
        },
      ])

      const result = await syncVenueCalendar('v1')

      expect(result.ok).toBe(true)
      expect(result.imported).toBe(1)
      expect(mockFetchIcs).toHaveBeenCalledWith('https://example.com/legacy.ics')
      expect(mockEventUpsert).toHaveBeenCalledTimes(1)
    })
  })

  describe('syncAllVenues', () => {
    it('only considers venues with calendar import enabled', async () => {
      mockVenueFindMany.mockResolvedValue([])

      await syncAllVenues()

      expect(mockVenueFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ deletedAt: null, isDemo: false, calendarImportEnabled: true }),
        }),
      )
    })

    it('reacts to the per-venue gate for a venue returned by the query', async () => {
      mockVenueFindMany.mockResolvedValue([{ id: 'v1' }])
      mockVenueFindFirst.mockResolvedValue({
        id: 'v1',
        calendarImportEnabled: false,
        googleCalendarUrl: 'https://example.com/legacy.ics',
        icalFeedUrl: null,
      })

      const result = await syncAllVenues()

      expect(result.ok).toBe(true)
      expect(result.imported).toBe(0)
      expect(mockFetchIcs).not.toHaveBeenCalled()
    })
  })
})
