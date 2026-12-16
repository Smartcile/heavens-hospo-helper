import { describe, expect, it } from 'vitest'
import {
  addDaysToKey,
  beoNeedsDownload,
  beoStatusLabel,
  beoStorageFilename,
  beoTypeLabel,
  bookingIdFromUid,
  bookingIncluded,
  bookingStatusLabel,
  buildIvvyRequest,
  dedupeIvvySessions,
  hasTimeComponent,
  hmacSha1Hex,
  ivvyCanonicalString,
  ivvyDateHeader,
  ivvyDateRangeFilter,
  ivvyErrorInfo,
  ivvyNextStart,
  ivvyPageStart,
  ivvySessionUid,
  ivvyBlockoutUid,
  ivvySyncDue,
  ivvyWindow,
  mapIvvyBlockoutToEvent,
  mapIvvySessionToEvent,
  md5Hex,
  normaliseIncludeStatuses,
  normaliseIvvyHost,
  parseIvvyBeo,
  parseIvvyBlockout,
  parseIvvyBooking,
  parseIvvyBookingDescription,
  parseIvvyEnvelope,
  parseIvvySession,
  parseIvvySpace,
  parseIvvyWallClock,
  pickLatestBeo,
  sessionPax,
  venueDateKey,
  wallClockDateKey,
  wallClockTime,
  withinWindow,
} from './ivvy'

describe('ivvy — content hashes + signing', () => {
  it('computes MD5 hex', () => {
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
  })

  it('computes HEX HMAC-SHA1 (not base64)', () => {
    // Well-known RFC 2202 vector.
    expect(hmacSha1Hex('key', 'The quick brown fox jumps over the lazy dog')).toBe(
      'de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9',
    )
    expect(hmacSha1Hex('key', 'The quick brown fox jumps over the lazy dog')).toMatch(
      /^[0-9a-f]{40}$/,
    )
  })

  it('builds the documented lowercased concatenation, not a newline string', () => {
    expect(
      ivvyCanonicalString({
        method: 'post',
        contentMd5: 'a09f600c77a6dbd947db24c61e8935ca',
        contentType: 'application/json',
        date: '',
        resource: '/api/1.0/test?action=ping',
        apiVersion: '1.0',
        ivvyHeaders: { 'IVVY-Date': '2012-04-03 22:23:24' },
      }),
    ).toBe(
      'posta09f600c77a6dbd947db24c61e8935caapplication/json/api/1.0/test?action=ping1.0ivvydate=2012-04-03 22:23:24',
    )
  })

  it('lowercases the whole string and folds only IVVY* headers', () => {
    expect(
      ivvyCanonicalString({
        method: 'POST',
        contentMd5: 'ABCDEF',
        contentType: 'application/json',
        date: '',
        resource: '/api/1.0/venue?action=getVenueList',
        apiVersion: '1.0',
        ivvyHeaders: {
          'X-Api-Version': '1.0',
          'IVVY-Date': '2026-12-03 01:02:03',
          'IVVY_Request_Id': 'ABC',
        },
      }),
    ).toBe(
      'postabcdefapplication/json/api/1.0/venue?action=getvenuelist1.0ivvydate=2026-12-03 01:02:03&ivvyrequestid=abc',
    )
  })

  it('reproduces the iVvy docs signed-request vector', () => {
    const plan = buildIvvyRequest({
      host: 'api.ap-southeast-2.ivvy.com',
      apiKey: 'test-key',
      apiSecret: 'test-secret',
      namespace: 'test',
      action: 'ping',
      params: { example: 'body' },
      now: new Date('2012-04-03T22:23:24.000Z'),
    })
    expect(plan.body).toBe('{"example":"body"}')
    expect(plan.headers['Content-MD5']).toBe('a09f600c77a6dbd947db24c61e8935ca')
    expect(plan.headers['IVVY-Date']).toBe('2012-04-03 22:23:24')
    expect(plan.headers['X-Api-Authorization']).toBe(
      'IWS test-key:0f1594d7b0923c439edceb01041aa910398d6284',
    )
  })

  it('formats IVVY-Date as UTC YYYY-MM-DD HH:mm:ss', () => {
    expect(ivvyDateHeader(new Date('2026-12-03T01:02:03.456Z'))).toBe('2026-12-03 01:02:03')
    expect(ivvyDateHeader(new Date('2026-01-02T23:59:59Z'))).toBe('2026-01-02 23:59:59')
  })

  it('builds a signed request with the documented headers', () => {
    const now = new Date('2026-12-03T01:02:03.000Z')
    const plan = buildIvvyRequest({
      host: 'api.ap-southeast-2.ivvy.com',
      apiKey: 'KEY',
      apiSecret: 'SECRET',
      namespace: 'venue',
      action: 'getBookingList',
      params: { venueId: 1, start: 0 },
      now,
    })
    expect(plan.method).toBe('POST')
    expect(plan.url).toBe('https://api.ap-southeast-2.ivvy.com/api/1.0/venue?action=getBookingList')
    expect(plan.body).toBe('{"venueId":1,"start":0}')
    expect(plan.headers['Content-Type']).toBe('application/json')
    expect(plan.headers['Content-MD5']).toBe(md5Hex(plan.body))
    expect(plan.headers['IVVY-Date']).toBe('2026-12-03 01:02:03')
    expect(plan.headers['X-Api-Version']).toBe('1.0')
    expect(plan.headers['X-Api-Authorization']).toBe(`IWS KEY:${hmacSha1Hex('SECRET', ivvyCanonicalString({
      method: 'post',
      contentMd5: plan.headers['Content-MD5'],
      contentType: 'application/json',
      date: '',
      resource: '/api/1.0/venue?action=getBookingList',
      apiVersion: '1.0',
      ivvyHeaders: { 'IVVY-Date': '2026-12-03 01:02:03' },
    }))}`)
  })

  it('reads duck-typed error details without instanceof', () => {
    expect(ivvyErrorInfo({ status: 401, code: '23002', message: 'nope' })).toEqual({
      status: 401,
      code: '23002',
      message: 'nope',
    })
    expect(ivvyErrorInfo(Object.assign(new Error('boom'), { status: 409 }))).toEqual({
      status: 409,
      code: null,
      message: 'boom',
    })
    expect(ivvyErrorInfo(null)).toEqual({ status: 0, code: null, message: 'UNKNOWN ERROR' })
  })

  it('accepts only ivvy.com hosts', () => {
    expect(normaliseIvvyHost('https://api.eu-west-2.ivvy.com/')).toBe('api.eu-west-2.ivvy.com')
    expect(normaliseIvvyHost('API.US-WEST-2.IVVY.COM')).toBe('api.us-west-2.ivvy.com')
    expect(normaliseIvvyHost('evil.example.com')).toBeNull()
    expect(normaliseIvvyHost('ivvy.com.evil.com')).toBeNull()
    expect(normaliseIvvyHost('')).toBeNull()
    expect(() =>
      buildIvvyRequest({ host: 'evil.com', apiKey: 'k', apiSecret: 's', namespace: 'venue', action: 'x' }),
    ).toThrow('INVALID IVVY HOST')
  })
})

describe('ivvy — paging', () => {
  it('pages at 100 per page', () => {
    expect(ivvyPageStart(0)).toBe(0)
    expect(ivvyPageStart(3)).toBe(300)
    expect(ivvyPageStart(-1)).toBe(0)
  })

  it('uses meta.totalResults when present', () => {
    expect(ivvyNextStart(250, 0, 100)).toBe(100)
    expect(ivvyNextStart(250, 200, 50)).toBeNull()
    expect(ivvyNextStart(100, 0, 100)).toBeNull()
  })

  it('falls back to a full page meaning "maybe more"', () => {
    expect(ivvyNextStart(null, 0, 100)).toBe(100)
    expect(ivvyNextStart(null, 100, 30)).toBeNull()
    expect(ivvyNextStart(null, 0, 0)).toBeNull()
  })

  it('parses the envelope tolerantly', () => {
    expect(parseIvvyEnvelope({ data: [{ id: 1 }], meta: { totalResults: 1 } })).toEqual({
      rows: [{ id: 1 }],
      totalResults: 1,
    })
    expect(parseIvvyEnvelope([{ id: 2 }])).toEqual({ rows: [{ id: 2 }], totalResults: null })
    expect(parseIvvyEnvelope({ result: [{ id: 3 }] }).rows).toHaveLength(1)
    expect(parseIvvyEnvelope('nope')).toEqual({ rows: [], totalResults: null })
  })
})

describe('ivvy — status maps', () => {
  it('maps booking statuses exactly as documented', () => {
    expect(bookingStatusLabel(1)).toBe('PROSPECTIVE')
    expect(bookingStatusLabel(2)).toBe('TENTATIVE')
    expect(bookingStatusLabel(3)).toBe('CONFIRMED')
    expect(bookingStatusLabel(4)).toBe('CANCELLED')
    expect(bookingStatusLabel(5)).toBe('ORDERING')
    expect(bookingStatusLabel(8)).toBe('NOT ACCEPTED')
    expect(bookingStatusLabel(9)).toBe('PROSPECTIVE HOLD')
    expect(bookingStatusLabel(6)).toBe('STATUS 6')
    expect(bookingStatusLabel(null)).toBeNull()
  })

  it('maps BEO statuses exactly as documented', () => {
    expect(beoStatusLabel(1)).toBe('BUILDING')
    expect(beoStatusLabel(2)).toBe('BUILDING ERROR')
    expect(beoStatusLabel(3)).toBe('DRAFT')
    expect(beoStatusLabel(4)).toBe('GENERATED')
    expect(beoStatusLabel(5)).toBe('SENT')
    expect(beoStatusLabel(8)).toBe('COMPLETED')
    expect(beoStatusLabel(9)).toBe('FINALISED')
  })

  it('sanitises the include list and always skips cancelled', () => {
    expect(normaliseIncludeStatuses([1, 2, 2, 4, 8, 99, '3'])).toEqual([1, 2, 3, 8])
    expect(normaliseIncludeStatuses('nope')).toEqual([1, 2, 3, 5])
    // An explicit empty list is preserved: it means "import nothing".
    expect(normaliseIncludeStatuses([])).toEqual([])
    expect(bookingIncluded(4, [1, 2, 3, 4, 5])).toBe(false)
    expect(bookingIncluded(null, [3])).toBe(true)
    expect(bookingIncluded(1, [2, 3])).toBe(false)
    expect(bookingIncluded(3, [2, 3])).toBe(true)
    expect(bookingIncluded(8, [1, 2, 3, 5])).toBe(false)
    expect(bookingIncluded(3, [])).toBe(false)
    expect(bookingIncluded(null, [])).toBe(false)
  })
})

describe('ivvy — wall clock + window', () => {
  it('parses venue wall clock into UTC parts, ignoring any offset', () => {
    expect(parseIvvyWallClock('2026-12-03T19:30:00+13:00')?.toISOString()).toBe(
      '2026-12-03T19:30:00.000Z',
    )
    expect(parseIvvyWallClock('2026-12-03 08:15')?.toISOString()).toBe('2026-12-03T08:15:00.000Z')
    expect(parseIvvyWallClock('2026-12-03')?.toISOString()).toBe('2026-12-03T00:00:00.000Z')
    expect(parseIvvyWallClock('not a date')).toBeNull()
    expect(hasTimeComponent('2026-12-03T19:30:00')).toBe(true)
    expect(hasTimeComponent('2026-12-03')).toBe(false)
    expect(wallClockDateKey(new Date('2026-12-03T19:30:00Z'))).toBe('2026-12-03')
    expect(wallClockTime(new Date('2026-12-03T19:30:00Z'))).toBe('19:30')
  })

  it('resolves the venue-local window', () => {
    // 2026-12-03 01:00 UTC = 14:00 in Auckland (NZDT, +13) — still the 3rd.
    const now = new Date('2026-12-03T01:00:00Z')
    expect(venueDateKey(now, 'Pacific/Auckland')).toBe('2026-12-03')
    expect(addDaysToKey('2026-12-03', -30)).toBe('2026-11-03')
    expect(addDaysToKey('2026-12-03', 365)).toBe('2027-12-03')
    expect(ivvyWindow(now, 'Pacific/Auckland', 30, 365)).toEqual({
      from: '2026-11-03',
      to: '2027-12-03',
    })
    expect(withinWindow(new Date('2026-12-03T00:00:00Z'), { from: '2026-12-01', to: '2026-12-03' })).toBe(true)
    expect(withinWindow(new Date('2026-12-04T00:00:00Z'), { from: '2026-12-01', to: '2026-12-03' })).toBe(false)
  })

  it('marks a daily sync due only on a new venue-local day', () => {
    const now = new Date('2026-12-03T01:00:00Z')
    expect(ivvySyncDue(null, now, 'Pacific/Auckland')).toBe(true)
    expect(ivvySyncDue(new Date('2026-12-01T20:00:00Z'), now, 'Pacific/Auckland')).toBe(true)
    expect(ivvySyncDue(new Date('2026-12-02T23:30:00Z'), now, 'Pacific/Auckland')).toBe(false)
  })
})

describe('ivvy — date range filters', () => {
  it('builds the flat filter the list actions accept', () => {
    expect(ivvyDateRangeFilter('dateEventStart', '2026-11-03', '2027-12-03')).toEqual({
      dateEventStart__GREATERTHAN: '2026-11-03 00:00:00',
      dateEventStart__LESSTHAN: '2027-12-03 23:59:59',
    })
    expect(ivvyDateRangeFilter('startDate', '2026-12-01', '2026-12-31')).toEqual({
      startDate__GREATERTHAN: '2026-12-01 00:00:00',
      startDate__LESSTHAN: '2026-12-31 23:59:59',
    })
  })
})

describe('ivvy — record parsing + mapping', () => {
  // Documented booking-list payload (trimmed): the status is `currentStatus`
  // and the contact is nested.
  const bookingRaw = {
    id: 55,
    venueId: 10,
    code: 'ABC123',
    name: 'Smith Wedding',
    currentStatus: 3,
    contact: {
      id: 3,
      firstName: 'Jane',
      lastName: 'Smith',
      email: 'jane@example.com',
      phone: '021 123 4567',
    },
    dateEventStart: '2026-12-12 00:00:00 UTC',
    dateEventEnd: '2026-12-13 00:00:00 UTC',
  }
  // Documented booking-session payload (trimmed): dates and times are separate
  // fields and pax lives in the attendee counts.
  const sessionRaw = {
    id: 900,
    bookingId: 55,
    name: 'Dinner',
    startDate: '2026-12-12',
    endDate: '2026-12-12',
    startTime: '18:00:00',
    endTime: '23:00:00',
    spaceId: 7,
    expectedAttendees: 120,
    agreedAttendees: 110,
    guaranteedAttendees: 100,
    setAttendees: 118,
    actualAttendees: 115,
    booking: {
      name: 'Smith Wedding',
      code: 'ABC123',
      contact: { firstName: 'Jane', lastName: 'Smith', email: 'jane@example.com' },
    },
  }

  it('parses a booking, preferring currentStatus over status', () => {
    const booking = parseIvvyBooking(bookingRaw)!
    expect(booking).toMatchObject({
      id: 55,
      code: 'ABC123',
      name: 'Smith Wedding',
      status: 3,
      guestCount: null,
      contactName: 'Jane Smith',
      contactEmail: 'jane@example.com',
      contactPhone: '021 123 4567',
    })
    expect(booking.dateStart).toBe('2026-12-12 00:00:00 UTC')
    expect(booking.dateEnd).toBe('2026-12-13 00:00:00 UTC')
    // `currentStatus` wins over a legacy `status`; the legacy key still works.
    expect(parseIvvyBooking({ ...bookingRaw, status: 1 })!.status).toBe(3)
    expect(parseIvvyBooking({ id: 56, status: 2 })!.status).toBe(2)
  })

  it('parses the documented session dates, times and attendee counts', () => {
    const session = parseIvvySession(sessionRaw)!
    expect(session).toMatchObject({
      id: 900,
      bookingId: 55,
      spaceId: 7,
      dateStart: '2026-12-12',
      dateEnd: '2026-12-12',
      startTime: '18:00:00',
      endTime: '23:00:00',
      attendees: { expected: 120, agreed: 110, guaranteed: 100, set: 118, actual: 115 },
    })
    // A session that puts the time in the date field still parses.
    expect(
      parseIvvySession({
        id: 901,
        bookingId: 55,
        dateStart: '2026-12-12T18:00:00',
        dateEnd: '2026-12-12T23:00:00',
      })!.dateStart,
    ).toBe('2026-12-12T18:00:00')
  })

  it('maps a session to one CalendarEvent keyed by booking+session', () => {
    const booking = parseIvvyBooking(bookingRaw)!
    const session = parseIvvySession(sessionRaw)!
    const fields = mapIvvySessionToEvent({
      booking,
      session,
      areaId: 'area-7',
      spaceName: 'Ballroom',
      beoNumbers: ['BEO-001'],
    })!
    expect(fields.uid).toBe('ivvy-session-55-900')
    expect(fields.title).toBe('SMITH WEDDING')
    expect(fields.startsAt.toISOString()).toBe('2026-12-12T18:00:00.000Z')
    expect(fields.endsAt?.toISOString()).toBe('2026-12-12T23:00:00.000Z')
    expect(fields.areaId).toBe('area-7')
    expect(fields.pax).toBe(120)
    expect(fields.location).toBe('Ballroom')
    expect(fields.description).toContain('BOOKING: ABC123')
    expect(fields.description).toContain('STATUS: CONFIRMED')
    expect(fields.description).toContain('CONTACT: Jane Smith · jane@example.com · 021 123 4567')
    expect(fields.description).toContain('PAX: 120')
    expect(fields.description).toContain('BEO: BEO-001')
    expect(ivvySessionUid(55, 900)).toBe(fields.uid)
    expect(bookingIdFromUid(fields.uid)).toBe(55)
    expect(bookingIdFromUid('ivvy-blockout-1')).toBeNull()
  })

  it('takes pax from the attendee counts, falling back to booking.guestCount', () => {
    const booking = { ...parseIvvyBooking(bookingRaw)!, guestCount: 80 }
    const session = parseIvvySession(sessionRaw)!
    expect(sessionPax(session)).toBe(120)
    expect(sessionPax(parseIvvySession({ ...sessionRaw, expectedAttendees: null })!)).toBe(110)
    expect(mapIvvySessionToEvent({ booking, session, areaId: null })!.pax).toBe(120)

    const bare = parseIvvySession({
      id: 902,
      bookingId: 55,
      startDate: '2026-12-12',
      startTime: '18:00:00',
      endDate: '2026-12-12',
      endTime: '23:00:00',
    })!
    expect(bare.attendees).toEqual({
      expected: null,
      agreed: null,
      guaranteed: null,
      set: null,
      actual: null,
    })
    expect(sessionPax(bare)).toBeNull()
    expect(mapIvvySessionToEvent({ booking, session: bare, areaId: null })!.pax).toBe(80)
  })

  it('round-trips the booking description', () => {
    const booking = parseIvvyBooking(bookingRaw)!
    const session = parseIvvySession(sessionRaw)!
    const fields = mapIvvySessionToEvent({
      booking,
      session,
      areaId: null,
      beoNumbers: ['A', 'B'],
    })!
    expect(parseIvvyBookingDescription(fields.description)).toEqual({
      code: 'ABC123',
      status: 'CONFIRMED',
      contact: 'Jane Smith · jane@example.com · 021 123 4567',
      pax: '120',
      beoNumbers: ['A', 'B'],
    })
  })

  it('maps a blockout at its real start and end times', () => {
    const blockout = parseIvvyBlockout({
      id: 3,
      venueId: 10,
      spaceId: 7,
      name: 'Maintenance',
      startDate: '2026-12-20',
      startTime: '10:00:00',
      endDate: '2026-12-20',
      endTime: '12:00:00',
      bookedById: 1,
    })!
    const fields = mapIvvyBlockoutToEvent({ blockout, areaId: 'area-7' })!
    expect(fields.uid).toBe(ivvyBlockoutUid(3))
    expect(fields.title).toBe('BLOCKED — MAINTENANCE')
    expect(fields.startsAt.toISOString()).toBe('2026-12-20T10:00:00.000Z')
    expect(fields.endsAt?.toISOString()).toBe('2026-12-20T12:00:00.000Z')
    expect(fields.allDay).toBe(false)
    expect(fields.description).toBeNull()
  })

  it('keeps a 00:00–23:59 blockout all-day', () => {
    const blockout = parseIvvyBlockout({
      id: 4,
      spaceId: 7,
      name: 'Public Holiday',
      startDate: '2026-12-20',
      startTime: '00:00:00',
      endDate: '2026-12-20',
      endTime: '23:59:00',
    })!
    const fields = mapIvvyBlockoutToEvent({ blockout, areaId: null })!
    expect(fields.allDay).toBe(true)
    expect(fields.startsAt.toISOString()).toBe('2026-12-20T00:00:00.000Z')
    expect(fields.endsAt?.toISOString()).toBe('2026-12-20T23:59:00.000Z')
  })

  it('parses spaces', () => {
    expect(parseIvvySpace({ id: 7, name: 'Ballroom' })).toEqual({ id: 7, name: 'Ballroom' })
    expect(parseIvvySpace({ name: 'no id' })).toBeNull()
  })
})

describe('ivvy — duplicate session collapse (#376)', () => {
  const window = {
    startsAt: new Date('2026-12-12T18:00:00Z'),
    endsAt: new Date('2026-12-12T23:00:00Z'),
  }
  const candidate = (overrides: Partial<{
    bookingId: number
    spaceId: number | null
    sessionId: number
    startsAt: Date
    endsAt: Date | null
  }> = {}) => ({
    bookingId: 55,
    spaceId: 7,
    sessionId: 900,
    ...window,
    ...overrides,
  })

  it('keeps one exact same booking+space+window duplicate with the lowest session id', () => {
    const lower = candidate({ sessionId: 899 })
    const higher = candidate({ sessionId: 900 })
    const result = dedupeIvvySessions([higher, lower])
    expect(result.kept).toEqual([lower])
    expect(result.dropped).toEqual([higher])
    expect(result.duplicateSessions).toBe(1)
  })

  it('keeps duplicates in different rooms, at different times, or on different bookings', () => {
    const items = [
      candidate({ sessionId: 900 }),
      candidate({ sessionId: 901, spaceId: 9 }),
      candidate({ sessionId: 902, startsAt: new Date('2026-12-12T19:00:00Z') }),
      candidate({ sessionId: 903, endsAt: new Date('2026-12-12T22:00:00Z') }),
      candidate({ sessionId: 904, bookingId: 56 }),
    ]
    const result = dedupeIvvySessions(items)
    expect(result.kept).toHaveLength(5)
    expect(result.dropped).toEqual([])
    expect(result.duplicateSessions).toBe(0)
  })

  it('keys a null space separately and keeps the lowest id deterministically', () => {
    const nullSpace = candidate({ sessionId: 905, spaceId: null })
    const nullSpaceDuplicate = candidate({ sessionId: 904, spaceId: null })
    const mappedSpace = candidate({ sessionId: 906, spaceId: 7 })
    const result = dedupeIvvySessions([nullSpace, mappedSpace, nullSpaceDuplicate])
    expect(result.kept.map((item) => item.sessionId).sort((a, b) => a - b)).toEqual([904, 906])
    expect(result.dropped.map((item) => item.sessionId)).toEqual([905])
    expect(result.duplicateSessions).toBe(1)
  })

  it('handles multiple duplicate groups independently', () => {
    const result = dedupeIvvySessions([
      candidate({ sessionId: 910 }),
      candidate({ sessionId: 908 }),
      candidate({ sessionId: 920, spaceId: 9 }),
      candidate({ sessionId: 921, spaceId: 9 }),
    ])
    expect(result.kept.map((item) => item.sessionId)).toEqual([908, 920])
    expect(result.dropped.map((item) => item.sessionId)).toEqual([910, 921])
    expect(result.duplicateSessions).toBe(2)
  })
})

describe('ivvy — BEO documents', () => {
  // Documented booking-BEO payload (trimmed).
  const beo = (overrides: Record<string, unknown> = {}) => ({
    id: 1114,
    venueId: 1,
    bookingId: 55,
    beoType: 3,
    beoNumber: 360,
    version: 1,
    versionNote: '',
    file: {
      url: 'https://signed.example/b.pdf',
      urlExpiry: '2026-12-03 01:08:24 UTC',
      filename: 'BEO-360.pdf',
    },
    templateName: 'Generic Venue Booking BEO',
    status: 4,
    createdBy: 1,
    createdDate: '2025-04-24 01:33:39 UTC',
    ...overrides,
  })

  it('parses a BEO and tolerates a pending file', () => {
    const parsed = parseIvvyBeo(beo())!
    expect(parsed).toMatchObject({
      id: 1114,
      bookingId: 55,
      beoNumber: '360',
      beoType: 'BOOKING BEO',
      templateName: 'Generic Venue Booking BEO',
      status: 4,
      version: '1',
      url: 'https://signed.example/b.pdf',
      filename: 'BEO-360.pdf',
    })
    expect(parseIvvyBeo(beo({ file: null }))?.url).toBeNull()
    expect(parseIvvyBeo({ beoNumber: 'no id' })).toBeNull()
  })

  it('maps every documented BEO type to a readable label', () => {
    expect(beoTypeLabel(3)).toBe('BOOKING BEO')
    expect(beoTypeLabel(6)).toBe('SESSION BEO')
    expect(beoTypeLabel(11)).toBe('E-BOOKING BEO')
    expect(beoTypeLabel(12)).toBe('E-SESSION BEO')
    // Numeric strings arrive when a value is read tolerantly.
    expect(beoTypeLabel('6')).toBe('SESSION BEO')
    expect(beoTypeLabel('Banquet')).toBe('Banquet')
    expect(beoTypeLabel(99)).toBe('TYPE 99')
    expect(beoTypeLabel(null)).toBeNull()
  })

  it('keeps only the latest version', () => {
    const rows = [parseIvvyBeo(beo({ id: 1, version: 1 }))!, parseIvvyBeo(beo({ id: 2, version: 3 }))!, parseIvvyBeo(beo({ id: 3, version: 2 }))!]
    expect(pickLatestBeo(rows)?.id).toBe(2)
    expect(pickLatestBeo([])).toBeNull()
  })

  it('builds a safe filename from the BEO number', () => {
    expect(beoStorageFilename({ id: 11, beoNumber: 'BEO-001' })).toBe('BEO-001.pdf')
    const traversal = beoStorageFilename({ id: 11, beoNumber: '../../etc/passwd' })
    expect(traversal.endsWith('.pdf')).toBe(true)
    expect(traversal).not.toContain('/')
    expect(traversal.startsWith('.')).toBe(false)
    expect(beoStorageFilename({ id: 11, beoNumber: '   ' })).toBe('beo-11.pdf')
  })

  it('downloads only when the file is missing or the version changed', () => {
    expect(beoNeedsDownload('2', '2', true)).toBe(false)
    expect(beoNeedsDownload('3', '2', true)).toBe(true)
    expect(beoNeedsDownload('2', '2', false)).toBe(true)
    // No version from the vendor: keep the cached copy.
    expect(beoNeedsDownload(null, '2', true)).toBe(false)
    expect(beoNeedsDownload(null, null, true)).toBe(false)
    expect(beoNeedsDownload('1', null, true)).toBe(true)
  })
})
