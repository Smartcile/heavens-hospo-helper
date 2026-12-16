import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn(), findMany: vi.fn() },
    area: { count: vi.fn() },
    calendarFeed: { count: vi.fn() },
    event: { count: vi.fn() },
    service: { count: vi.fn() },
    booking: { count: vi.fn() },
    beoTemplate: { count: vi.fn() },
    calendarEvent: { count: vi.fn(), findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { findFloorPlanBlockers, findFloorPlanSetupBlockers } from './floorplan-usage.server'

beforeEach(() => {
  vi.clearAllMocks()
  prisma.floorPlan.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1', slug: 'main' })
  prisma.floorPlanSetup.findFirst.mockResolvedValue({ id: 's-event', calendarEventId: null })
  prisma.floorPlanSetup.findMany.mockResolvedValue([{ id: 's-default', isDefault: true, calendarEventId: null }])
  prisma.area.count.mockResolvedValue(0)
  prisma.calendarFeed.count.mockResolvedValue(0)
  prisma.event.count.mockResolvedValue(0)
  prisma.service.count.mockResolvedValue(0)
  prisma.booking.count.mockResolvedValue(0)
  prisma.beoTemplate.count.mockResolvedValue(0)
  prisma.calendarEvent.count.mockResolvedValue(0)
  prisma.calendarEvent.findMany.mockResolvedValue([])
})

describe('findFloorPlanBlockers', () => {
  it('returns no blockers for a missing/deleted plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)

    expect(await findFloorPlanBlockers('p1')).toEqual([])
    expect(prisma.area.count).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.findMany).not.toHaveBeenCalled()
  })

  it('returns no blockers when nothing references the plan', async () => {
    expect(await findFloorPlanBlockers('p1')).toEqual([])
  })

  it('counts rooms, room calendars and saved (non-default) layouts', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      { id: 's-default', isDefault: true, calendarEventId: null },
      { id: 's-event', isDefault: false, calendarEventId: null },
    ])
    prisma.area.count.mockResolvedValue(3)
    prisma.calendarFeed.count.mockResolvedValue(2)

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.map((b) => [b.kind, b.count, b.label, b.href])).toEqual([
      ['ROOM', 3, 'Used by 3 rooms', '/admin/settings?tab=rooms'],
      ['CALENDAR_FEED', 2, 'Linked to 2 room calendars', '/admin/settings?tab=rooms'],
      ['SAVED_LAYOUT', 1, 'Has a saved layout', '/admin/events?tab=rooms&sub=table-plans'],
    ])
    expect(prisma.area.count).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: null },
    })
    expect(prisma.calendarFeed.count).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: null },
    })
    expect(prisma.floorPlanSetup.findMany).toHaveBeenCalledWith({
      where: { floorPlanId: 'p1', deletedAt: null },
      select: { id: true, isDefault: true, calendarEventId: true },
    })
  })

  it('counts the default layout’s event/service refs even though it is not a saved layout', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([{ id: 's-default', isDefault: true }])
    prisma.event.count.mockResolvedValue(2)
    prisma.service.count.mockResolvedValue(1)

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.map((b) => b.kind)).toEqual(['EVENT', 'SERVICE'])
    expect(prisma.event.count).toHaveBeenCalledWith({
      where: { deletedAt: null, setupId: { in: ['s-default'] } },
    })
    expect(prisma.service.count).toHaveBeenCalledWith({
      where: { deletedAt: null, tablePlanSetupId: { in: ['s-default'] } },
    })
  })

  it('counts live bookings through the seating setup and through held tables', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      { id: 's-default', isDefault: true, calendarEventId: null },
      { id: 's-event', isDefault: false, calendarEventId: null },
    ])
    prisma.booking.count.mockResolvedValue(6)

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.find((b) => b.kind === 'BOOKING')).toEqual({
      kind: 'BOOKING',
      count: 6,
      label: 'Used by 6 bookings',
      href: '/admin/ops?tab=bookings',
    })
    expect(prisma.booking.count).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        OR: [
          { seatingSetupId: { in: ['s-default', 's-event'] } },
          {
            tables: {
              some: { setupItem: { setupId: { in: ['s-default', 's-event'] }, deletedAt: null } },
            },
          },
        ],
      },
    })
  })

  it('counts event templates and only MANUAL calendar events on the plan slug', async () => {
    prisma.beoTemplate.count.mockResolvedValue(1)
    prisma.calendarEvent.findMany.mockResolvedValue([{ id: 'ce-1' }, { id: 'ce-2' }])

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.map((b) => [b.kind, b.count])).toEqual([
      ['EVENT_TEMPLATE', 1],
      ['CALENDAR_EVENT', 2],
    ])
    expect(prisma.beoTemplate.count).toHaveBeenCalledWith({
      where: { deletedAt: null, defaultSetupId: { in: ['s-default'] } },
    })
    // Imported events are derived from a room calendar (blocked via CALENDAR_FEED)
    // and cannot be edited individually, so they never block on their own.
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        deletedAt: null,
        OR: [{ source: 'MANUAL', floorPlanSlug: 'main' }],
      },
      select: { id: true },
    })
  })

  it('blocks on a layout pinned to a calendar event even without the plan slug', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      { id: 's-default', isDefault: true, calendarEventId: null },
      { id: 's-event', isDefault: false, calendarEventId: 'ce-pinned' },
    ])
    prisma.calendarEvent.findMany.mockResolvedValue([{ id: 'ce-pinned' }])

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.find((b) => b.kind === 'CALENDAR_EVENT')).toEqual({
      kind: 'CALENDAR_EVENT',
      count: 1,
      label: 'Linked from a calendar event',
      href: '/admin/calendar',
    })
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        deletedAt: null,
        OR: [
          { source: 'MANUAL', floorPlanSlug: 'main' },
          { id: { in: ['ce-pinned'] } },
        ],
      },
      select: { id: true },
    })
  })

  it('counts an event reachable through both the plan slug and a pin once', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      { id: 's-default', isDefault: true, calendarEventId: 'ce-both' },
      { id: 's-event', isDefault: false, calendarEventId: 'ce-both' },
    ])
    // findMany returns distinct rows, so the DB itself dedupes the shared event.
    prisma.calendarEvent.findMany.mockResolvedValue([{ id: 'ce-both' }])

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.filter((b) => b.kind === 'CALENDAR_EVENT')).toHaveLength(1)
    expect(blockers.find((b) => b.kind === 'CALENDAR_EVENT')?.count).toBe(1)
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledTimes(1)
  })

  it('ignores soft-deleted rooms, feeds and layouts', async () => {
    await findFloorPlanBlockers('p1')

    expect(prisma.area.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }))
    expect(prisma.calendarFeed.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }))
    expect(prisma.floorPlanSetup.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }))
  })

  it('skips the setup-ref queries when the plan has no live layouts', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([])

    expect(await findFloorPlanBlockers('p1')).toEqual([])
    expect(prisma.event.count).not.toHaveBeenCalled()
    expect(prisma.service.count).not.toHaveBeenCalled()
    expect(prisma.booking.count).not.toHaveBeenCalled()
    expect(prisma.beoTemplate.count).not.toHaveBeenCalled()
  })

  it('returns blockers in the fixed human order', async () => {
    prisma.floorPlanSetup.findMany.mockResolvedValue([
      { id: 's-default', isDefault: true, calendarEventId: null },
      { id: 's-event', isDefault: false, calendarEventId: 'ce-1' },
    ])
    prisma.area.count.mockResolvedValue(1)
    prisma.calendarFeed.count.mockResolvedValue(1)
    prisma.event.count.mockResolvedValue(1)
    prisma.service.count.mockResolvedValue(1)
    prisma.booking.count.mockResolvedValue(1)
    prisma.beoTemplate.count.mockResolvedValue(1)
    prisma.calendarEvent.findMany.mockResolvedValue([{ id: 'ce-1' }])

    const blockers = await findFloorPlanBlockers('p1')

    expect(blockers.map((b) => b.kind)).toEqual([
      'ROOM',
      'CALENDAR_FEED',
      'SAVED_LAYOUT',
      'EVENT',
      'SERVICE',
      'BOOKING',
      'EVENT_TEMPLATE',
      'CALENDAR_EVENT',
    ])
  })
})

describe('findFloorPlanSetupBlockers', () => {
  it('returns no blockers for a missing/deleted layout', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)

    expect(await findFloorPlanSetupBlockers('s-event')).toEqual([])
    expect(prisma.event.count).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 's-event', deletedAt: null },
      select: { id: true, calendarEventId: true },
    })
  })

  it('counts the four live layout references and nothing plan-specific', async () => {
    prisma.event.count.mockResolvedValue(2)
    prisma.service.count.mockResolvedValue(1)
    prisma.booking.count.mockResolvedValue(3)
    prisma.beoTemplate.count.mockResolvedValue(1)

    const blockers = await findFloorPlanSetupBlockers('s-event')

    expect(blockers.map((b) => [b.kind, b.count])).toEqual([
      ['EVENT', 2],
      ['SERVICE', 1],
      ['BOOKING', 3],
      ['EVENT_TEMPLATE', 1],
    ])
    expect(prisma.area.count).not.toHaveBeenCalled()
    expect(prisma.calendarFeed.count).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.count).not.toHaveBeenCalled()
    expect(prisma.event.count).toHaveBeenCalledWith({
      where: { deletedAt: null, setupId: { in: ['s-event'] } },
    })
  })

  it('returns no blockers when the layout is unused', async () => {
    expect(await findFloorPlanSetupBlockers('s-event')).toEqual([])
  })

  it('blocks a layout pinned to a live calendar event', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({ id: 's-event', calendarEventId: 'ce-1' })
    prisma.calendarEvent.count.mockResolvedValue(1)

    const blockers = await findFloorPlanSetupBlockers('s-event')

    expect(blockers).toEqual([
      {
        kind: 'CALENDAR_EVENT',
        count: 1,
        label: 'Linked from a calendar event',
        href: '/admin/calendar',
      },
    ])
    expect(prisma.calendarEvent.count).toHaveBeenCalledWith({
      where: { id: 'ce-1', deletedAt: null },
    })
  })

  it('does not block a layout pinned to a soft-deleted event', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({ id: 's-event', calendarEventId: 'ce-dead' })
    prisma.calendarEvent.count.mockResolvedValue(0)

    expect(await findFloorPlanSetupBlockers('s-event')).toEqual([])
    expect(prisma.calendarEvent.count).toHaveBeenCalledWith({
      where: { id: 'ce-dead', deletedAt: null },
    })
  })

  it('skips the pinned-event lookup when the layout has no pin', async () => {
    await findFloorPlanSetupBlockers('s-event')

    expect(prisma.calendarEvent.count).not.toHaveBeenCalled()
  })
})
