import { describe, expect, it } from 'vitest'
import { groupEventsByBooking, type GroupableEvent } from './event-groups'

interface TestEvent extends GroupableEvent {
  pax?: number | null
}

function event(overrides: Partial<TestEvent> & { id: string }): TestEvent {
  return {
    source: 'IVVY',
    title: 'SMITH WEDDING',
    startsAt: '2026-11-12T18:00:00.000Z',
    endsAt: '2026-11-12T23:00:00.000Z',
    location: null,
    areaId: null,
    areaName: null,
    ivvyBookingId: null,
    blockout: false,
    clash: false,
    ...overrides,
  }
}

describe('groupEventsByBooking', () => {
  it('keeps a single-room booking as one group with its own key', () => {
    const single = event({ id: 'e1', ivvyBookingId: 55, areaId: 'a1', areaName: 'BALLROOM' })
    const groups = groupEventsByBooking([single])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toEqual({ key: 'ivvy-booking:55', bookingId: 55, members: [single] })
  })

  it('merges two sessions from the same booking and orders members by start then room then id', () => {
    // Input deliberately out of order: terrace starts later than ballroom.
    const terrace = event({
      id: 'e2',
      ivvyBookingId: 55,
      areaId: 'a2',
      areaName: 'TERRACE',
      startsAt: '2026-11-12T19:00:00.000Z',
      endsAt: '2026-11-12T22:00:00.000Z',
    })
    const ballroom = event({
      id: 'e1',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
    })
    const groups = groupEventsByBooking([terrace, ballroom])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('ivvy-booking:55')
    expect(groups[0].bookingId).toBe(55)
    expect(groups[0].members.map((m) => m.id)).toEqual(['e1', 'e2'])
  })

  it('orders same-start members by room name, then id', () => {
    const terraceB = event({
      id: 'e3',
      ivvyBookingId: 55,
      areaId: 'a2',
      areaName: 'TERRACE',
      startsAt: '2026-11-12T18:00:00.000Z',
    })
    const ballroomB = event({
      id: 'e2',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
    })
    const ballroomA = event({
      id: 'e1',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
    })
    const groups = groupEventsByBooking([terraceB, ballroomB, ballroomA])
    // ballroomB/ballroomA collapse as exact duplicates (same room + window),
    // keeping the lowest id; terrace follows the ballroom.
    expect(groups[0].members.map((m) => m.id)).toEqual(['e1', 'e3'])
  })

  it('does not merge different bookings', () => {
    const first = event({ id: 'e1', ivvyBookingId: 55 })
    const second = event({ id: 'e2', ivvyBookingId: 56 })
    const groups = groupEventsByBooking([first, second])
    expect(groups.map((g) => g.key)).toEqual(['ivvy-booking:55', 'ivvy-booking:56'])
    expect(groups.every((g) => g.members.length === 1)).toBe(true)
  })

  it('never merges a blockout into a booking group', () => {
    const session = event({ id: 'e1', ivvyBookingId: 55, uid: 'ivvy-session-55-900' })
    const blockoutByFlag = event({
      id: 'b1',
      ivvyBookingId: 55,
      blockout: true,
      uid: 'ivvy-blockout-3',
    })
    const blockoutByUid = event({
      id: 'b2',
      ivvyBookingId: 55,
      uid: 'ivvy-blockout-4',
    })
    const groups = groupEventsByBooking([session, blockoutByFlag, blockoutByUid])
    expect(groups.map((g) => g.key)).toEqual([
      'ivvy-booking:55',
      'event:b1',
      'event:b2',
    ])
    expect(groups[1]).toEqual({ key: 'event:b1', bookingId: null, members: [blockoutByFlag] })
    expect(groups[2]).toEqual({ key: 'event:b2', bookingId: null, members: [blockoutByUid] })
  })

  it('leaves non-iVvy events untouched, preserving input order', () => {
    const laterManual = event({
      id: 'm1',
      source: 'MANUAL',
      ivvyBookingId: 55,
      startsAt: '2026-11-12T20:00:00.000Z',
    })
    const earlierGoogle = event({
      id: 'g1',
      source: 'GOOGLE',
      ivvyBookingId: 55,
      startsAt: '2026-11-12T08:00:00.000Z',
    })
    const groups = groupEventsByBooking([laterManual, earlierGoogle])
    expect(groups.map((g) => g.key)).toEqual(['event:m1', 'event:g1'])
    expect(groups[0].members).toEqual([laterManual])
    expect(groups[1].members).toEqual([earlierGoogle])
  })

  it('keeps rows without a numeric booking id (null/redacted) as singletons', () => {
    const nullId = event({ id: 'e1', ivvyBookingId: null })
    const undefinedId = event({ id: 'e2' })
    const groups = groupEventsByBooking([
      nullId,
      { ...undefinedId, ivvyBookingId: undefined },
    ])
    expect(groups.map((g) => g.key)).toEqual(['event:e1', 'event:e2'])
    expect(groups.every((g) => g.bookingId === null && g.members.length === 1)).toBe(true)
  })

  it('collapses exact same-room+window duplicates and ORs their clash flag', () => {
    const laterIdClash = event({
      id: 'e2',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
      endsAt: '2026-11-12T23:00:00.000Z',
      pax: 80,
      clash: true,
    })
    const lowerId = event({
      id: 'e1',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
      endsAt: '2026-11-12T23:00:00.000Z',
      pax: 80,
      clash: false,
    })
    const otherRoom = event({
      id: 'e3',
      ivvyBookingId: 55,
      areaId: 'a2',
      areaName: 'TERRACE',
      startsAt: '2026-11-12T18:00:00.000Z',
      endsAt: '2026-11-12T23:00:00.000Z',
      pax: 40,
    })
    const groups = groupEventsByBooking([laterIdClash, lowerId, otherRoom])
    expect(groups).toHaveLength(1)
    expect(groups[0].members.map((m) => m.id)).toEqual(['e1', 'e3'])
    expect(groups[0].members[0].clash).toBe(true)
    expect(groups[0].members[0].pax).toBe(80)
    expect(groups[0].members[1].pax).toBe(40)
  })

  it('does not collapse same-room sessions with different windows', () => {
    const first = event({
      id: 'e1',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
      endsAt: '2026-11-12T20:00:00.000Z',
    })
    const second = event({
      id: 'e2',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T20:00:00.000Z',
      endsAt: '2026-11-12T23:00:00.000Z',
    })
    const groups = groupEventsByBooking([first, second])
    expect(groups[0].members.map((m) => m.id)).toEqual(['e1', 'e2'])
  })

  it('keeps groups in input first-appearance order while sorting grouped members', () => {
    const manualFirst = event({ id: 'm1', source: 'MANUAL', startsAt: '2026-11-12T09:00:00.000Z' })
    const terrace = event({
      id: 'e2',
      ivvyBookingId: 55,
      areaId: 'a2',
      areaName: 'TERRACE',
      startsAt: '2026-11-12T19:00:00.000Z',
    })
    const manualSecond = event({ id: 'm2', source: 'MANUAL', startsAt: '2026-11-12T10:00:00.000Z' })
    const ballroom = event({
      id: 'e1',
      ivvyBookingId: 55,
      areaId: 'a1',
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
    })
    const groups = groupEventsByBooking([manualFirst, terrace, manualSecond, ballroom])
    expect(groups.map((g) => g.key)).toEqual(['event:m1', 'ivvy-booking:55', 'event:m2'])
    expect(groups[1].members.map((m) => m.id)).toEqual(['e1', 'e2'])
  })
})
