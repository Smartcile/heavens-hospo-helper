import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    booking: { findMany: vi.fn() },
    event: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { findRoomBlockers, guardRoomOccupancy } from './room-occupancy.server'

const AREA = {
  id: 'restaurant',
  name: 'RESTAURANT',
  venueId: 'v1',
  components: [
    { componentArea: { id: 'main', name: 'MAIN DINING' } },
    { componentArea: { id: 'bar', name: 'BAR' } },
  ],
  partOfCombinations: [],
}

const OTHER_AREA = {
  id: 'bar',
  name: 'BAR',
  components: [],
  partOfCombinations: [{ combinationArea: { id: 'restaurant', name: 'RESTAURANT' } }],
}

const IVVY = {
  id: 'ce1',
  venueId: 'v1',
  title: 'SMITH WEDDING',
  startsAt: new Date('2026-12-12T18:00:00Z'),
  endsAt: new Date('2026-12-12T23:00:00Z'),
  allDay: false,
  areaId: 'main',
  area: { name: 'MAIN DINING' },
}

const BOOKING = {
  id: 'b1',
  venueId: 'v1',
  contactName: 'JONES',
  date: new Date('2026-12-12T00:00:00Z'),
  startTime: '19:00',
  endTime: '21:00',
  status: 'CONFIRMED',
  areaId: 'bar',
  area: { name: 'BAR' },
}

const BEO = {
  id: 'e1',
  venueId: 'v1',
  name: 'WEDDING RECEPTION',
  eventDate: new Date('2026-12-12T00:00:00Z'),
  startTime: '17:00',
  endTime: '22:00',
  areaId: null,
  area: null,
  setup: { areaId: 'main', area: { name: 'MAIN DINING' } },
}

const QUERY = {
  areaId: 'restaurant',
  dateKey: '2026-12-12',
  startTime: '18:00',
  endTime: '20:00',
}

/** A booking made by the receiving venue (v2) in the owner's (v1) room. */
const RECEIVER_BOOKING = {
  ...BOOKING,
  id: 'b2',
  venueId: 'v2',
  contactName: 'LEE',
}

/** A BEO run by the receiving venue (v2) in the owner's (v1) room. */
const RECEIVER_BEO = {
  ...BEO,
  id: 'e2',
  venueId: 'v2',
  name: 'PRIVATE PARTY',
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.area.findFirst.mockResolvedValue(AREA)
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
  prisma.event.findMany.mockResolvedValue([])
})

describe('findRoomBlockers', () => {
  it('uses the room family across the four batched queries', async () => {
    await findRoomBlockers(QUERY)

    const calendarWhere = prisma.calendarEvent.findMany.mock.calls[0][0].where
    expect(calendarWhere.source).toBe('IVVY')
    expect(calendarWhere.areaId.in).toEqual(['restaurant', 'main', 'bar'])
    expect(calendarWhere.startsAt.lt).toEqual(new Date('2026-12-12T20:00:00Z'))
    expect(calendarWhere.OR).toEqual([
      { endsAt: null },
      { endsAt: { gt: new Date('2026-12-12T18:00:00Z') } },
    ])

    const bookingWhere = prisma.booking.findMany.mock.calls[0][0].where
    expect(bookingWhere.areaId.in).toEqual(['restaurant', 'main', 'bar'])
    expect(bookingWhere.status.in).toEqual(['PENDING', 'CONFIRMED', 'SEATED', 'COMPLETED'])
    expect(bookingWhere.date.gte).toEqual(new Date('2026-12-11T00:00:00Z'))
    expect(bookingWhere.date.lte).toEqual(new Date('2026-12-12T00:00:00Z'))

    const eventWhere = prisma.event.findMany.mock.calls[0][0].where
    expect(eventWhere.status.in).toEqual(['CONFIRMED', 'IN_PROGRESS'])
    expect(eventWhere.OR).toEqual([
      { areaId: { in: ['restaurant', 'main', 'bar'] } },
      { areaId: null, setup: { deletedAt: null, areaId: { in: ['restaurant', 'main', 'bar'] } } },
    ])
  })

  it('groups iVvy, booking and BEO blockers and filters non-overlap in memory', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      IVVY,
      { ...IVVY, id: 'ce-late', startsAt: new Date('2026-12-12T20:00:00Z') },
    ])
    prisma.booking.findMany.mockResolvedValue([
      BOOKING,
      { ...BOOKING, id: 'b-cancelled', status: 'CANCELLED' },
    ])
    prisma.event.findMany.mockResolvedValue([
      BEO,
      // The explicit room wins over the setup room: an event in another room
      // whose setup happens to point at a family room never blocks.
      {
        ...BEO,
        id: 'e-elsewhere',
        areaId: 'deck',
        area: { name: 'DECK' },
      },
    ])

    const result = await findRoomBlockers(QUERY)
    expect(result.area).toEqual({ id: 'restaurant', name: 'RESTAURANT' })
    expect(result.blockers.map((b) => [b.source, b.id, b.roomName, b.startsAt, b.endsAt])).toEqual([
      ['EVENT', 'e1', 'MAIN DINING', '2026-12-12 17:00', '2026-12-12 22:00'],
      ['IVVY', 'ce1', 'MAIN DINING', '2026-12-12 18:00', '2026-12-12 23:00'],
      ['BOOKING', 'b1', 'BAR', '2026-12-12 19:00', '2026-12-12 21:00'],
    ])
    expect(result.blockers.map((b) => b.href)).toEqual([
      '/admin/events?tab=events',
      '/admin/calendar',
      '/admin/ops?tab=bookings',
    ])
  })

  it('passes the self-exclusion ids to the booking and event reads', async () => {
    await findRoomBlockers({
      ...QUERY,
      exclude: { bookingIds: ['b1'], eventIds: ['e1', 'e2'] },
    })
    expect(prisma.booking.findMany.mock.calls[0][0].where.id).toEqual({ notIn: ['b1'] })
    expect(prisma.event.findMany.mock.calls[0][0].where.id).toEqual({ notIn: ['e1', 'e2'] })
  })

  it('uses the parent family when the target room is a component', async () => {
    prisma.area.findFirst.mockResolvedValue(OTHER_AREA)
    await findRoomBlockers({ ...QUERY, areaId: 'bar' })
    expect(prisma.booking.findMany.mock.calls[0][0].where.areaId.in).toEqual([
      'bar',
      'restaurant',
    ])
  })

  it('returns nothing when the area does not exist', async () => {
    prisma.area.findFirst.mockResolvedValue(null)
    const result = await findRoomBlockers(QUERY)
    expect(result).toEqual({ area: null, blockers: [] })
    expect(prisma.booking.findMany).not.toHaveBeenCalled()
  })

  it('keeps names for the room owner', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([IVVY])
    prisma.booking.findMany.mockResolvedValue([BOOKING])
    prisma.event.findMany.mockResolvedValue([BEO])

    const result = await findRoomBlockers({ ...QUERY, actingVenueId: 'v1' })
    expect(result.blockers.map((b) => b.title).sort()).toEqual([
      'JONES',
      'SMITH WEDDING',
      'WEDDING RECEPTION',
    ])
  })

  it('redacts customer and event names for a non-owner acting venue (#321/B4)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([IVVY])
    prisma.booking.findMany.mockResolvedValue([BOOKING])
    prisma.event.findMany.mockResolvedValue([BEO])

    const result = await findRoomBlockers({
      ...QUERY,
      actingVenueId: 'v2',
    })
    expect(result.blockers.map((b) => b.title).sort()).toEqual(['BLOCKED', 'BLOCKED', 'RESERVED'])
    expect(result.blockers.every((b) => !/SMITH|JONES|WEDDING/i.test(b.title))).toBe(true)
    // Times/counts/rooms are still exposed so the receiver can see the clash.
    expect(result.blockers.map((b) => [b.source, b.roomName, b.startsAt, b.endsAt])).toEqual([
      ['EVENT', 'MAIN DINING', '2026-12-12 17:00', '2026-12-12 22:00'],
      ['IVVY', 'MAIN DINING', '2026-12-12 18:00', '2026-12-12 23:00'],
      ['BOOKING', 'BAR', '2026-12-12 19:00', '2026-12-12 21:00'],
    ])
  })

  it('selects each blocker venue so redaction can key per row (#354)', async () => {
    await findRoomBlockers(QUERY)
    expect(prisma.calendarEvent.findMany.mock.calls[0][0].select.venueId).toBe(true)
    expect(prisma.booking.findMany.mock.calls[0][0].select.venueId).toBe(true)
    expect(prisma.event.findMany.mock.calls[0][0].select.venueId).toBe(true)
  })

  it('lets a receiving venue read its OWN booking in the owner room (#354)', async () => {
    prisma.booking.findMany.mockResolvedValue([RECEIVER_BOOKING])

    const result = await findRoomBlockers({ ...QUERY, actingVenueId: 'v2' })
    expect(result.blockers.map((b) => [b.source, b.title])).toEqual([['BOOKING', 'LEE']])
  })

  it('hides a receiving venue booking from the room owner (#354)', async () => {
    prisma.booking.findMany.mockResolvedValue([RECEIVER_BOOKING])

    const result = await findRoomBlockers({ ...QUERY, actingVenueId: 'v1' })
    expect(result.blockers.map((b) => [b.source, b.title])).toEqual([['BOOKING', 'RESERVED']])
  })

  it('keeps the owner event name and blocks the receiver event for the owner (#354)', async () => {
    prisma.event.findMany.mockResolvedValue([BEO, RECEIVER_BEO])

    const result = await findRoomBlockers({ ...QUERY, actingVenueId: 'v1' })
    expect(result.blockers.map((b) => [b.source, b.title]).sort()).toEqual([
      ['EVENT', 'BLOCKED'],
      ['EVENT', 'WEDDING RECEPTION'],
    ])
  })

  it('masks a same-venue booking when the caller cannot view bookings', async () => {
    prisma.booking.findMany.mockResolvedValue([RECEIVER_BOOKING])

    const result = await findRoomBlockers({
      ...QUERY,
      actingVenueId: 'v2',
      canViewBookings: false,
    })
    expect(result.blockers.map((b) => [b.source, b.title])).toEqual([['BOOKING', 'RESERVED']])
  })

  it('redacts every blocker when the acting venue is unknown (fail closed)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([IVVY])
    prisma.booking.findMany.mockResolvedValue([BOOKING])
    prisma.event.findMany.mockResolvedValue([BEO])

    const result = await findRoomBlockers(QUERY)
    expect(result.blockers.map((b) => b.title).sort()).toEqual(['BLOCKED', 'BLOCKED', 'RESERVED'])
  })
})

describe('guardRoomOccupancy', () => {
  beforeEach(() => {
    prisma.calendarEvent.findMany.mockResolvedValue([IVVY])
  })

  it('answers 409 with canOverride false without the override key', async () => {
    const result = await guardRoomOccupancy({
      ...QUERY,
      canOverride: false,
      reason: 'A perfectly good reason',
    })
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      body: {
        error: 'ROOM BLOCKED — RESTAURANT',
        code: 'ROOM_BLOCKED',
        canOverride: false,
      },
    })
  })

  it('answers 409 (never 403) when a non-override viewer sends a reason', async () => {
    const result = await guardRoomOccupancy({
      ...QUERY,
      canOverride: false,
      reason: 'A perfectly good reason',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(409)
  })

  it('returns the normal blocker panel when an override viewer has not typed a reason', async () => {
    const result = await guardRoomOccupancy({ ...QUERY, canOverride: true, reason: '' })
    expect(result).toMatchObject({ ok: false, status: 409 })
    if (!result.ok && 'canOverride' in result.body) expect(result.body.canOverride).toBe(true)
  })

  it('answers 400 for a too-short override reason', async () => {
    const result = await guardRoomOccupancy({ ...QUERY, canOverride: true, reason: 'TOO SHORT' })
    expect(result).toMatchObject({
      ok: false,
      status: 400,
      body: { error: 'OVERRIDE REASON MUST BE 10–500 CHARACTERS' },
    })
  })

  it('answers 400 for a too-long override reason', async () => {
    const result = await guardRoomOccupancy({ ...QUERY, canOverride: true, reason: 'x'.repeat(501) })
    expect(result).toMatchObject({
      ok: false,
      status: 400,
      body: { error: 'OVERRIDE REASON MUST BE 10–500 CHARACTERS' },
    })
  })

  it('returns audit stamps for a valid admin override', async () => {
    const result = await guardRoomOccupancy({
      ...QUERY,
      canOverride: true,
      actorId: 'u1',
      actorName: 'ADMIN ONE',
      reason: '  APPROVED BY THE OWNER  ',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.areaName).toBe('RESTAURANT')
      expect(result.stamps).toMatchObject({
        occupancyOverrideById: 'u1',
        occupancyOverrideByName: 'ADMIN ONE',
        occupancyOverrideReason: 'APPROVED BY THE OWNER',
      })
      expect(Array.isArray(result.stamps?.occupancyOverrideBlockers)).toBe(true)
    }
  })

  it('never overrides when allowOverride is false (worker routes)', async () => {
    const result = await guardRoomOccupancy({
      ...QUERY,
      canOverride: true,
      allowOverride: false,
      reason: 'APPROVED BY THE OWNER',
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
    if (!result.ok && 'canOverride' in result.body) expect(result.body.canOverride).toBe(false)
  })

  it('passes a clean save and returns no stamps', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([])
    const result = await guardRoomOccupancy({ ...QUERY, canOverride: true })
    expect(result).toEqual({ ok: true, stamps: null, areaName: 'RESTAURANT' })
  })
})
