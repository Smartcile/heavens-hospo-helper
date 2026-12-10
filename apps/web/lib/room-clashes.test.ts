import { describe, expect, it } from 'vitest'
import {
  bookingEffectiveAreaId,
  buildAreaFamilies,
  buildClashPairs,
  clashBookingIdFromUid,
  clashKindFromUid,
  clashSignature,
  describeRoomClashTime,
  eventEffectiveAreaId,
  isClashLocalCandidate,
  overlapWindow,
  type ClashBookingRow,
  type ClashEventRow,
  type ClashIvvyRow,
} from './room-clashes'

const AREAS = [
  { id: 'restaurant', name: 'RESTAURANT' },
  { id: 'main', name: 'MAIN DINING' },
  { id: 'bar', name: 'BAR' },
  { id: 'deck', name: 'DECK' },
]

const LINKS = [
  { combinationAreaId: 'restaurant', componentAreaId: 'main' },
  { combinationAreaId: 'restaurant', componentAreaId: 'bar' },
]

function families() {
  return buildAreaFamilies(AREAS, LINKS)
}

function session(over: Partial<ClashIvvyRow> = {}): ClashIvvyRow {
  return {
    id: 'ce1',
    uid: 'ivvy-session-55-900',
    title: 'SMITH WEDDING',
    startsAt: new Date('2026-12-12T18:00:00Z'),
    endsAt: new Date('2026-12-12T23:00:00Z'),
    allDay: false,
    areaId: 'restaurant',
    ...over,
  }
}

function booking(over: Partial<ClashBookingRow> = {}): ClashBookingRow {
  return {
    id: 'b1',
    contactName: 'JONES',
    date: new Date('2026-12-12T00:00:00Z'),
    startTime: '19:00',
    endTime: '21:00',
    status: 'CONFIRMED',
    areaId: 'main',
    venueId: 'v1',
    seatingSetup: null,
    service: null,
    ...over,
  }
}

function beo(over: Partial<ClashEventRow> = {}): ClashEventRow {
  return {
    id: 'e1',
    name: 'WEDDING RECEPTION',
    eventDate: new Date('2026-12-12T00:00:00Z'),
    startTime: '17:00',
    endTime: '22:00',
    status: 'CONFIRMED',
    areaId: 'bar',
    venueId: 'v1',
    bookingId: null,
    ivvyBookingId: null,
    setup: null,
    ...over,
  }
}

function pairs(over: {
  ivvyEvents?: ClashIvvyRow[]
  bookings?: ClashBookingRow[]
  events?: ClashEventRow[]
} = {}) {
  return buildClashPairs({
    ivvyEvents: over.ivvyEvents ?? [session()],
    bookings: over.bookings ?? [],
    events: over.events ?? [],
    families: families(),
  })
}

describe('iVvy uid helpers', () => {
  it('reads the kind and booking id from the stable uid formats', () => {
    expect(clashKindFromUid('ivvy-session-55-900')).toBe('SESSION')
    expect(clashKindFromUid('ivvy-blockout-9')).toBe('BLOCKOUT')
    expect(clashKindFromUid('event-42')).toBeNull()
    expect(clashBookingIdFromUid('ivvy-session-55-900')).toBe(55)
    expect(clashBookingIdFromUid('ivvy-blockout-9')).toBeNull()
  })
})

describe('buildAreaFamilies', () => {
  it('anchors self + components + combinations and never includes siblings', () => {
    const map = families()
    expect(map.get('restaurant')?.map((r) => r.id)).toEqual(['restaurant', 'main', 'bar'])
    expect(map.get('main')?.map((r) => r.id)).toEqual(['main', 'restaurant'])
    expect(map.get('bar')?.map((r) => r.id)).toEqual(['bar', 'restaurant'])
    expect(map.get('deck')?.map((r) => r.id)).toEqual(['deck'])
  })

  it('ignores soft-deleted rooms and links', () => {
    const map = buildAreaFamilies(
      [...AREAS, { id: 'old', name: 'OLD ROOM', deletedAt: new Date() }],
      [...LINKS, { combinationAreaId: 'restaurant', componentAreaId: 'old', deletedAt: new Date() }],
    )
    expect(map.get('restaurant')?.map((r) => r.id)).toEqual(['restaurant', 'main', 'bar'])
    expect(map.has('old')).toBe(false)
  })
})

describe('local candidate rules', () => {
  it('occupies every booking status except CANCELLED and NO_SHOW', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED']) {
      expect(isClashLocalCandidate('BOOKING', { status })).toBe(true)
    }
    expect(isClashLocalCandidate('BOOKING', { status: 'CANCELLED' })).toBe(false)
    expect(isClashLocalCandidate('BOOKING', { status: 'NO_SHOW' })).toBe(false)
  })

  it('accepts only CONFIRMED/IN_PROGRESS BEOs and never a pushed BEO', () => {
    expect(isClashLocalCandidate('EVENT', { status: 'CONFIRMED', bookingId: null })).toBe(true)
    expect(isClashLocalCandidate('EVENT', { status: 'IN_PROGRESS', bookingId: null })).toBe(true)
    expect(isClashLocalCandidate('EVENT', { status: 'TENTATIVE', bookingId: null })).toBe(false)
    expect(isClashLocalCandidate('EVENT', { status: 'CONFIRMED', bookingId: 'b1' })).toBe(false)
  })

  it('resolves the effective booking room with the #305 fallbacks', () => {
    expect(bookingEffectiveAreaId(booking({ areaId: 'main' }))).toBe('main')
    expect(
      bookingEffectiveAreaId(
        booking({ areaId: null, seatingSetup: { areaId: 'bar', deletedAt: null } }),
      ),
    ).toBe('bar')
    expect(
      bookingEffectiveAreaId(
        booking({
          areaId: null,
          seatingSetup: { areaId: 'bar', deletedAt: new Date() },
          service: { tablePlanSetup: { areaId: 'main', deletedAt: null } },
        }),
      ),
    ).toBe('main')
    expect(bookingEffectiveAreaId(booking({ areaId: null }))).toBeNull()
  })

  it('resolves the effective BEO room from the event or its setup', () => {
    expect(eventEffectiveAreaId(beo({ areaId: 'bar' }))).toBe('bar')
    expect(eventEffectiveAreaId(beo({ areaId: null, setup: { areaId: 'main', deletedAt: null } }))).toBe('main')
    expect(eventEffectiveAreaId(beo({ areaId: null, setup: { areaId: 'main', deletedAt: new Date() } }))).toBeNull()
  })
})

describe('clashSignature', () => {
  const base = {
    ivvyUid: 'ivvy-session-55-900',
    ivvyAreaId: 'restaurant',
    ivvyStartMs: 1_000,
    ivvyEndMs: 2_000,
    localKind: 'BOOKING' as const,
    localId: 'b1',
    localAreaId: 'main',
    localStartMs: 1_500,
    localEndMs: 1_800,
  }

  it('is stable when only the local status moves (status is not compared)', () => {
    const a = booking({ status: 'CONFIRMED' })
    const b = booking({ status: 'SEATED' })
    const [pairA] = pairs({ bookings: [a] })
    const [pairB] = pairs({ bookings: [b] })
    expect(pairA.signature).toBe(pairB.signature)
  })

  it('changes when a time, room or record changes', () => {
    expect(clashSignature({ ...base, ivvyEndMs: 2_001 })).not.toBe(clashSignature(base))
    expect(clashSignature({ ...base, ivvyAreaId: 'main' })).not.toBe(clashSignature(base))
    expect(clashSignature({ ...base, localId: 'b2' })).not.toBe(clashSignature(base))
    expect(clashSignature({ ...base, localAreaId: 'bar' })).not.toBe(clashSignature(base))
  })
})

describe('buildClashPairs', () => {
  it('pairs an iVvy session with a booking in a component room', () => {
    const result = pairs({ bookings: [booking()] })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      ivvyEventId: 'ce1',
      ivvyKind: 'SESSION',
      ivvyBookingId: 55,
      localKind: 'BOOKING',
      localId: 'b1',
      localVenueId: 'v1',
      ivvyAreaId: 'restaurant',
      localAreaId: 'main',
    })
    expect(result[0].startsAt).toEqual(new Date('2026-12-12T18:00:00Z'))
    expect(result[0].endsAt).toEqual(new Date('2026-12-12T23:00:00Z'))
  })

  it('pairs a BEO in a combination room and a sibling room never clashes', () => {
    expect(pairs({ events: [beo()] })).toHaveLength(1)
    expect(pairs({ bookings: [booking({ areaId: 'deck' })] })).toHaveLength(0)
  })

  it('never pairs a BEO with its own pushed Booking', () => {
    expect(pairs({ events: [beo({ bookingId: 'b1' })] })).toHaveLength(0)
  })

  it('skips a BEO imported from the same iVvy booking, but not its blockouts', () => {
    expect(pairs({ events: [beo({ areaId: 'main', ivvyBookingId: 55 })] })).toHaveLength(0)
    expect(
      pairs({
        ivvyEvents: [
          session({ id: 'ce-block', uid: 'ivvy-blockout-9', title: 'ROOM BLOCKED' }),
        ],
        events: [beo({ areaId: 'main', ivvyBookingId: 55 })],
      }),
    ).toHaveLength(1)
  })

  it('ignores cancelled/no-show bookings and non-occupying/tentative BEOs', () => {
    expect(pairs({ bookings: [booking({ status: 'CANCELLED' })] })).toHaveLength(0)
    expect(pairs({ bookings: [booking({ status: 'NO_SHOW' })] })).toHaveLength(0)
    expect(pairs({ events: [beo({ status: 'TENTATIVE' })] })).toHaveLength(0)
  })

  it('uses the seating-setup and service-plan rooms for legacy bookings', () => {
    expect(
      pairs({
        bookings: [booking({ areaId: null, seatingSetup: { areaId: 'main', deletedAt: null } })],
      }),
    ).toHaveLength(1)
    expect(
      pairs({
        bookings: [
          booking({
            areaId: null,
            seatingSetup: null,
            service: { tablePlanSetup: { areaId: 'main', deletedAt: null } },
          }),
        ],
      }),
    ).toHaveLength(1)
  })

  it('is half-open: touching windows do not clash', () => {
    expect(pairs({ bookings: [booking({ startTime: '23:00', endTime: '23:59' })] })).toHaveLength(0)
    expect(pairs({ bookings: [booking({ startTime: '17:00', endTime: '18:00' })] })).toHaveLength(0)
    expect(pairs({ bookings: [booking({ startTime: '17:59', endTime: '18:01' })] })).toHaveLength(1)
  })

  it('normalises all-day iVvy rows incl. the 00:00–23:59 blockout and multi-day spans', () => {
    expect(
      pairs({
        ivvyEvents: [
          session({
            uid: 'ivvy-blockout-9',
            allDay: true,
            startsAt: new Date('2026-12-12T00:00:00Z'),
            endsAt: new Date('2026-12-12T23:59:00Z'),
          }),
        ],
        bookings: [booking({ startTime: '23:00', endTime: '23:59' })],
      }),
    ).toHaveLength(1)

    expect(
      pairs({
        ivvyEvents: [
          session({
            uid: 'ivvy-blockout-9',
            allDay: true,
            startsAt: new Date('2026-12-11T00:00:00Z'),
            endsAt: new Date('2026-12-14T00:00:00Z'),
          }),
        ],
        bookings: [booking({ date: new Date('2026-12-13T00:00:00Z'), startTime: '23:00', endTime: '23:59' })],
      }),
    ).toHaveLength(1)
    expect(
      pairs({
        ivvyEvents: [
          session({
            uid: 'ivvy-blockout-9',
            allDay: true,
            startsAt: new Date('2026-12-11T00:00:00Z'),
            endsAt: new Date('2026-12-14T00:00:00Z'),
          }),
        ],
        bookings: [booking({ date: new Date('2026-12-14T00:00:00Z'), startTime: '00:00', endTime: '02:00' })],
      }),
    ).toHaveLength(0)
  })

  it('handles an overnight iVvy window against the next day', () => {
    expect(
      pairs({
        ivvyEvents: [
          session({
            startsAt: new Date('2026-12-12T22:00:00Z'),
            endsAt: new Date('2026-12-13T02:00:00Z'),
          }),
        ],
        bookings: [booking({ date: new Date('2026-12-13T00:00:00Z'), startTime: '01:00', endTime: '02:00' })],
      }),
    ).toHaveLength(1)
  })

  it('keeps a past pair (time passing is not a resolution)', () => {
    expect(
      pairs({
        ivvyEvents: [
          session({
            startsAt: new Date('2020-01-01T18:00:00Z'),
            endsAt: new Date('2020-01-01T23:00:00Z'),
          }),
        ],
        bookings: [booking({ date: new Date('2020-01-01T00:00:00Z') })],
      }),
    ).toHaveLength(1)
  })

  it('dedupes one pair even when the same booking is supplied twice', () => {
    expect(pairs({ bookings: [booking(), booking()] })).toHaveLength(1)
  })

  it('reports the overlap window', () => {
    const overlap = overlapWindow(session(), 'BOOKING', booking())
    expect(overlap).toEqual({
      startMs: Date.UTC(2026, 11, 12, 19, 0),
      endMs: Date.UTC(2026, 11, 12, 21, 0),
    })
  })
})

describe('describeRoomClashTime', () => {
  it('renders day-first times and all-day rows', () => {
    expect(describeRoomClashTime('2026-12-12 18:00', '2026-12-12 23:00')).toBe(
      'SAT 12-12-2026 18:00–23:00',
    )
    expect(describeRoomClashTime('2026-12-12 22:00', '2026-12-13 02:00')).toBe(
      'SAT 12-12-2026 22:00 – SUN 13-12-2026 02:00',
    )
    expect(describeRoomClashTime('2026-12-12 00:00', '2026-12-13 00:00', true)).toBe(
      'SAT 12-12-2026 · ALL DAY',
    )
  })
})
