import { describe, it, expect } from 'vitest'
import { googleEmbedToIcal, feedsForVenue } from '@/lib/ical'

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
