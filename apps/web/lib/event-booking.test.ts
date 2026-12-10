import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prisma, logEventEvent, findRoomBlockers } = vi.hoisted(() => ({
  prisma: {
    event: { findFirst: vi.fn(), update: vi.fn() },
    calendarEvent: { upsert: vi.fn() },
    booking: { create: vi.fn(), update: vi.fn() },
    bookingTable: { deleteMany: vi.fn(), createMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    wooOrder: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    wooOrderItem: { deleteMany: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn() },
  },
  logEventEvent: vi.fn(),
  findRoomBlockers: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/events.server', () => ({ logEventEvent }))
vi.mock('@/lib/furniture-server', () => ({ resolvePlacedFurniture: vi.fn() }))
vi.mock('@/lib/service-seating', () => ({ planSeatingOnTables: vi.fn() }))
vi.mock('@/lib/service-seating.server', () => ({
  seatFailureMessage: () => 'NOT SEATED',
  seatPartyOnServicePlan: vi.fn(),
  setupOccupiedTableIds: vi.fn(),
}))
vi.mock('@/lib/room-occupancy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./room-occupancy.server')>()
  return { ...actual, findRoomBlockers }
})

import { pushEventToBookings } from './event-booking'

function baseEvent(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    venueId: 'v1',
    name: 'WEDDING',
    eventType: null,
    eventDate: new Date('2026-11-26T00:00:00Z'),
    startTime: '17:00',
    endTime: '23:00',
    guestCount: 80,
    contactName: 'SMITH',
    contactPhone: null,
    contactEmail: null,
    notes: null,
    serviceId: null,
    setupId: null,
    areaId: 'a1',
    bookingId: null,
    blocks: [],
    depositAmount: null,
    customerId: null,
    menuId: null,
    customer: null,
    service: null,
    setup: null,
    occupancyOverrideAt: null,
    occupancyOverrideById: null,
    occupancyOverrideByName: null,
    occupancyOverrideReason: null,
    occupancyOverrideBlockers: null,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.event.update.mockResolvedValue({})
  prisma.booking.create.mockResolvedValue({ id: 'b1' })
  prisma.bookingTable.deleteMany.mockResolvedValue({ count: 0 })
  prisma.menuItem.findMany.mockResolvedValue([])
  prisma.calendarEvent.upsert.mockResolvedValue({ id: 'cal1' })
  findRoomBlockers.mockResolvedValue({ area: { id: 'a1', name: 'ROOM A' }, blockers: [] })
})

describe('pushEventToBookings — room copy (#189)', () => {
  it('stamps the event room on the calendar event and the booking', async () => {
    prisma.event.findFirst.mockResolvedValue(baseEvent({ areaId: 'a1' }))

    const result = await pushEventToBookings('e1', 'v1')
    expect(result.ok).toBe(true)

    expect(prisma.calendarEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ areaId: 'a1' }),
        create: expect.objectContaining({ areaId: 'a1' }),
      }),
    )
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a1' }),
    })
  })

  it('falls back to the chosen setup’s room when the event has none', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        areaId: null,
        setupId: 's1',
        setup: { id: 's1', name: 'LAYOUT', areaId: 'a2', floorPlan: { slug: 'main' } },
      }),
    )

    await pushEventToBookings('e1', 'v1')

    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a2' }),
    })
  })
})

describe('pushEventToBookings — room occupancy (#305)', () => {
  const BLOCKER = {
    source: 'BOOKING' as const,
    id: 'b-other',
    roomId: 'a1',
    roomName: 'ROOM A',
    title: 'OTHER PARTY',
    startsAt: '2026-11-26 18:00',
    endsAt: '2026-11-26 20:00',
    allDay: false,
    href: '/admin/ops?tab=bookings',
  }

  it('refuses a push into an occupied room, excluding the event and its booking', async () => {
    prisma.event.findFirst.mockResolvedValue(baseEvent({ bookingId: 'b-own' }))
    findRoomBlockers.mockResolvedValue({ area: { id: 'a1', name: 'ROOM A' }, blockers: [BLOCKER] })

    const result = await pushEventToBookings('e1', 'v1')

    expect(result).toEqual({
      ok: false,
      reason: 'ROOM_BLOCKED',
      areaName: 'ROOM A',
      blockers: [BLOCKER],
    })
    expect(findRoomBlockers).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        exclude: { eventIds: ['e1'], bookingIds: ['b-own'] },
      }),
    )
    expect(prisma.booking.create).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
  })

  it('proceeds when the event carries an override and copies the stamps', async () => {
    const overrideAt = new Date('2026-12-01T09:00:00Z')
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        occupancyOverrideAt: overrideAt,
        occupancyOverrideById: 'u1',
        occupancyOverrideByName: 'ADMIN ONE',
        occupancyOverrideReason: 'APPROVED BY THE OWNER',
        occupancyOverrideBlockers: [BLOCKER],
      }),
    )
    findRoomBlockers.mockResolvedValue({ area: { id: 'a1', name: 'ROOM A' }, blockers: [BLOCKER] })

    const result = await pushEventToBookings('e1', 'v1')

    expect(result.ok).toBe(true)
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        occupancyOverrideAt: overrideAt,
        occupancyOverrideById: 'u1',
        occupancyOverrideByName: 'ADMIN ONE',
        occupancyOverrideReason: 'APPROVED BY THE OWNER',
        occupancyOverrideBlockers: [BLOCKER],
      }),
    })
  })

  it('refuses a new clash outside the stamped override snapshot', async () => {
    // The override was granted for a booking that is no longer the blocker
    // (e.g. a different one arrived after the sync). A stale stamp must not
    // authorise it; the event needs a fresh override.
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
        occupancyOverrideById: 'u1',
        occupancyOverrideByName: 'ADMIN ONE',
        occupancyOverrideReason: 'APPROVED BY THE OWNER',
        occupancyOverrideBlockers: [{ ...BLOCKER, id: 'b-old' }],
      }),
    )
    findRoomBlockers.mockResolvedValue({ area: { id: 'a1', name: 'ROOM A' }, blockers: [BLOCKER] })

    const result = await pushEventToBookings('e1', 'v1')

    expect(result).toEqual({
      ok: false,
      reason: 'ROOM_BLOCKED',
      areaName: 'ROOM A',
      blockers: [BLOCKER],
    })
    expect(prisma.booking.create).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
  })
})
