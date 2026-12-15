import { describe, it, expect, vi, beforeEach } from 'vitest'

const { prisma, logEventEvent, findRoomBlockers, findSetupForVenue, floorPlanSetupWhereForVenue } = vi.hoisted(() => ({
  prisma: {
    event: { findFirst: vi.fn(), update: vi.fn() },
    calendarEvent: { upsert: vi.fn() },
    booking: { create: vi.fn(), update: vi.fn() },
    bookingTable: { deleteMany: vi.fn(), createMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    menuItemVenue: { findMany: vi.fn() },
    wooOrder: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    wooOrderItem: { deleteMany: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn() },
    customer: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
  logEventEvent: vi.fn(),
  findRoomBlockers: vi.fn(),
  findSetupForVenue: vi.fn(),
  floorPlanSetupWhereForVenue: vi.fn(),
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
vi.mock('@/lib/floorplan-scope.server', () => ({
  findSetupForVenue,
  floorPlanSetupWhereForVenue,
}))
vi.mock('@/lib/room-occupancy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./room-occupancy.server')>()
  return { ...actual, findRoomBlockers }
})

import { seatPartyOnServicePlan } from '@/lib/service-seating.server'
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
  prisma.menuItemVenue.findMany.mockResolvedValue([])
  prisma.customer.findMany.mockResolvedValue([])
  prisma.customer.create.mockResolvedValue({ id: 'c-new' })
  prisma.customer.update.mockResolvedValue({})
  prisma.calendarEvent.upsert.mockResolvedValue({ id: 'cal1' })
  findRoomBlockers.mockResolvedValue({ area: { id: 'a1', name: 'ROOM A' }, blockers: [] })
  findSetupForVenue.mockResolvedValue(null)
  floorPlanSetupWhereForVenue.mockResolvedValue({ deletedAt: null, OR: [] })
  vi.mocked(seatPartyOnServicePlan).mockResolvedValue({ ok: false, reason: 'NO_PLAN' })
})

describe('pushEventToBookings — shared product pricing (#320)', () => {
  it('prices a shared product at the receiving venue override', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        blocks: [
          {
            id: 'blk1',
            type: 'MENU_SELECTION',
            title: 'MENU',
            config: { items: [{ menuItemId: 'shared-1', qty: 2, unit: 'EACH' }] },
            sortOrder: 0,
          },
        ],
      }),
    )
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        priceOverride: 15,
        menuItem: {
          id: 'shared-1',
          name: 'SHARED DISH',
          price: 12,
          pricingMode: null,
          servesMin: null,
          servesMax: null,
          minQty: null,
          leadTimeDays: null,
          venue: {
            id: 'v2',
            name: 'TWO',
            isActive: true,
            deletedAt: null,
            sharingEnabled: true,
            sharingScopes: null,
          },
        },
      },
    ])
    prisma.wooOrder.findFirst.mockResolvedValue(null)
    prisma.wooOrder.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'o1',
      orderNumber: 'M-0001',
      ...data,
    }))

    const result = await pushEventToBookings('e1', 'v1')
    expect(result.ok).toBe(true)
    expect(prisma.wooOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          items: {
            create: [expect.objectContaining({ menuItemId: 'shared-1', unitPrice: 15, qty: 2 })],
          },
        }),
      }),
    )
  })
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
      }),
    )
    findSetupForVenue.mockResolvedValue({
      id: 's1',
      name: 'LAYOUT',
      areaId: 'a2',
      floorPlanId: 'p1',
      floorPlan: { slug: 'main', name: 'MAIN' },
    })

    await pushEventToBookings('e1', 'v1')

    expect(findSetupForVenue).toHaveBeenCalledWith('s1', 'v1', expect.anything())
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: 'a2', seatingSetupId: 's1' }),
    })
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ floorPlanSlug: 'main', floorPlanName: 'LAYOUT' }),
      }),
    )
  })

  it('ignores a layout this venue may not use (#318)', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({ areaId: null, setupId: 'foreign' }),
    )
    findSetupForVenue.mockResolvedValue(null)

    const result = await pushEventToBookings('e1', 'v1')

    expect(result.ok).toBe(true)
    // The foreign layout must not stamp a room, a seating layout or its plan.
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: null, seatingSetupId: null, floorPlanSlug: null }),
    })
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ areaId: null, floorPlanSlug: null, floorPlanName: null }),
      }),
    )
    if (result.ok) {
      expect(result.warnings).toContain('NO SERVICE OR LAYOUT — BOOKING LEFT UNSEATED')
      expect(result.seatedTableIds).toEqual([])
    }
  })

  it('carries the event customerId onto the booking and pre-order (#119)', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        customerId: 'c-event',
        blocks: [
          {
            id: 'blk1',
            type: 'MENU_SELECTION',
            title: 'MENU',
            config: { items: [{ menuItemId: 'm1', qty: 1, unit: 'EACH' }] },
            sortOrder: 0,
          },
        ],
      }),
    )
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'DISH', price: 10, pricingMode: null, servesMin: null, servesMax: null, minQty: null, leadTimeDays: null },
    ])
    prisma.wooOrder.findFirst.mockResolvedValue(null)
    prisma.wooOrder.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'o1', ...data }))

    const result = await pushEventToBookings('e1', 'v1')
    expect(result.ok).toBe(true)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-event')
    expect(prisma.wooOrder.create.mock.calls[0][0].data.customerId).toBe('c-event')
  })

  it('resolves a customer from event contacts when customerId is null', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({ customerId: null, contactEmail: 'ada@example.com', contactPhone: null }),
    )
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-found', name: 'ADA', emailKey: 'ada@example.com', phoneKey: null },
    ])

    const result = await pushEventToBookings('e1', 'v1')
    expect(result.ok).toBe(true)
    expect(prisma.booking.create.mock.calls[0][0].data.customerId).toBe('c-found')
    expect(prisma.event.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining({ customerId: 'c-found' }),
    })
  })

  it('never uses a legacy foreign service plan’s room (#318 review)', async () => {
    prisma.event.findFirst.mockResolvedValue(
      baseEvent({
        areaId: null,
        serviceId: 'svc1',
        service: { id: 'svc1', name: 'DINNER', tablePlanSetupId: 's-foreign' },
      }),
    )
    findSetupForVenue.mockResolvedValue(null)

    const result = await pushEventToBookings('e1', 'v1')

    expect(result.ok).toBe(true)
    expect(findSetupForVenue).toHaveBeenCalledWith('s-foreign', 'v1', expect.anything())
    // NO_PLAN: no room, no seating layout, no plan copy on the calendar event.
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ areaId: null, floorPlanSlug: null, floorPlanName: null }),
      }),
    )
    expect(prisma.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ areaId: null, seatingSetupId: null, floorPlanSlug: null }),
    })
    expect(prisma.bookingTable.createMany).not.toHaveBeenCalled()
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
