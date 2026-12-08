import { describe, it, expect, vi, afterEach } from 'vitest'
import { googleEmbedToIcal, feedsForVenue, parseIcs } from '@/lib/ical'

describe('googleEmbedToIcal', () => {
  it('passes through iCal links', () => {
    const link = 'https://calendar.google.com/calendar/ical/abc/basic.ics'
    expect(googleEmbedToIcal(link)).toEqual([link])
  })

  it('returns empty array for invalid links', () => {
    expect(googleEmbedToIcal('')).toEqual([])
    expect(googleEmbedToIcal('not-a-url')).toEqual([])
  })

  it('rejects unsupported Google link format gracefully', () => {
    expect(googleEmbedToIcal('https://calendar.google.com/calendar/u/0?cid=abc')).toEqual([])
  })

  it('decodes URL-safe base64 src values from a modern embed', () => {
    const embed =
      'https://calendar.google.com/calendar/embed?height=600&wkst=1&src=YXRocWR4dnF6bTFkd2k0QGdyb3VwLmNhbGVuZGFyLmdvb2dsZS5jb20&color=%230B8043'
    expect(googleEmbedToIcal(embed)).toEqual([
      'https://calendar.google.com/calendar/ical/athqdxvqzm1dwi4%40group.calendar.google.com/public/basic.ics',
    ])
  })

  it('decodes padded standard base64 src values', () => {
    const embed =
      'https://calendar.google.com/calendar/embed?src=YXRocWR4dnF6bTFkd2k0QGdyb3VwLmNhbGVuZGFyLmdvb2dsZS5jb20%3D'
    expect(googleEmbedToIcal(embed)).toEqual([
      'https://calendar.google.com/calendar/ical/athqdxvqzm1dwi4%40group.calendar.google.com/public/basic.ics',
    ])
  })

  it('accepts both base64 alphabets', () => {
    // `?@?.?` encodes to P0A/Lj8= (standard) and P0A_Lj8 (URL-safe).
    const standard = 'https://calendar.google.com/calendar/embed?src=P0A%2FLj8%3D'
    const urlSafe = 'https://calendar.google.com/calendar/embed?src=P0A_Lj8'
    const expected = [
      'https://calendar.google.com/calendar/ical/%3F%40%3F.%3F/public/basic.ics',
    ]
    expect(googleEmbedToIcal(standard)).toEqual(expected)
    expect(googleEmbedToIcal(urlSafe)).toEqual(expected)
  })

  it('leaves a plain calendar id src untouched', () => {
    const embed = 'https://calendar.google.com/calendar/embed?src=one%40gmail.com'
    expect(googleEmbedToIcal(embed)).toEqual([
      'https://calendar.google.com/calendar/ical/one%40gmail.com/public/basic.ics',
    ])
  })

  it('keeps the raw src when it does not decode to a calendar id', () => {
    const embed = 'https://calendar.google.com/calendar/embed?src=abc123'
    expect(googleEmbedToIcal(embed)).toEqual([
      'https://calendar.google.com/calendar/ical/abc123/public/basic.ics',
    ])
  })
})

describe('feedsForVenue', () => {
  it('returns ICAL feeds for provided URLs', () => {
    const feeds = feedsForVenue({ googleCalendarUrl: null, icalFeedUrl: 'https://example.com/feed.ics' })
    expect(feeds).toHaveLength(1)
    expect(feeds[0].source).toBe('ICAL')
    expect(feeds[0].url).toBe('https://example.com/feed.ics')
  })

  it('converts webcal to https', () => {
    const feeds = feedsForVenue({ googleCalendarUrl: null, icalFeedUrl: 'webcal://example.com/feed.ics' })
    expect(feeds[0].url).toBe('https://example.com/feed.ics')
  })

  it('returns empty for no feeds configured', () => {
    expect(feedsForVenue({ googleCalendarUrl: null, icalFeedUrl: null })).toEqual([])
    expect(feedsForVenue({ googleCalendarUrl: '', icalFeedUrl: '' })).toEqual([])
  })

  it('handles Google iCal URL', () => {
    const link = 'https://calendar.google.com/calendar/ical/abc123/basic.ics'
    const feeds = feedsForVenue({ googleCalendarUrl: link, icalFeedUrl: null })
    expect(feeds).toHaveLength(1)
    expect(feeds[0].source).toBe('GOOGLE')
  })
})

describe('parseIcs recurrence (delegated expander)', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps the same per-occurrence UIDs and window bounds', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T00:00:00.000Z'))

    const events = parseIcs([
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:standup@example.com',
      'DTSTART:20261005T090000Z',
      'DTEND:20261005T093000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      'SUMMARY:STANDUP',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'))

    expect(events.map((e) => e.uid)).toEqual([
      'standup@example.com_20261005',
      'standup@example.com_20261012',
      'standup@example.com_20261019',
    ])
    expect(events.map((e) => e.startsAt.toISOString().slice(0, 10))).toEqual([
      '2026-10-05',
      '2026-10-12',
      '2026-10-19',
    ])
    expect(events.every((e) => e.startsAt.toISOString().slice(11) === '09:00:00.000Z')).toBe(true)
    expect(events[1].endsAt?.toISOString()).toBe('2026-10-12T09:30:00.000Z')
  })

  it('keeps an all-day feed occurrence on its date-only UNTIL day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T00:00:00.000Z'))

    const events = parseIcs([
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:allday@example.com',
      'DTSTART;VALUE=DATE:20261102',
      'RRULE:FREQ=DAILY;UNTIL=20261104',
      'SUMMARY:ALL DAY RUN',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'))

    expect(events.map((e) => e.uid)).toEqual([
      'allday@example.com_20261102',
      'allday@example.com_20261103',
      'allday@example.com_20261104',
    ])
  })

  it('still skips EXDATE days and keeps the seed fallback', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T00:00:00.000Z'))

    const events = parseIcs([
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:weekly@example.com',
      'DTSTART:20261006T100000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=3',
      'EXDATE:20261013T100000Z',
      'SUMMARY:WEEKLY MEETING',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'))

    expect(events.map((e) => e.uid)).toEqual([
      'weekly@example.com_20261006',
      'weekly@example.com_20261020',
    ])
  })
})
