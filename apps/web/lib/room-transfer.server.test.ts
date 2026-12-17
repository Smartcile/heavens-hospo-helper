import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, areaScopeWhereForVenue, recordVenueShareEvent } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    areaVenue: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    areaCombinationItem: { findMany: vi.fn(), updateMany: vi.fn() },
    calendarFeed: { findMany: vi.fn(), updateMany: vi.fn() },
    calendarEvent: { count: vi.fn(), updateMany: vi.fn() },
    weatherRule: { count: vi.fn(), updateMany: vi.fn() },
    booking: { count: vi.fn(), updateMany: vi.fn() },
    event: { count: vi.fn(), updateMany: vi.fn() },
    floorPlanSetup: { count: vi.fn(), updateMany: vi.fn() },
    floorPlan: { findFirst: vi.fn(), findMany: vi.fn() },
    venue: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
  areaScopeWhereForVenue: vi.fn(),
  recordVenueShareEvent: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/venue-sharing.server', () => ({ areaScopeWhereForVenue, recordVenueShareEvent }))

import { planRoomTransfer, type RoomTransferSnapshot } from './room-transfer'
import {
  buildRoomTransferSnapshot,
  executeRoomTransfer,
  loadRoomForTransfer,
  loadTransferVenue,
  type RoomTransferRoomRow,
  type RoomTransferVenueRow,
} from './room-transfer.server'

const SOURCE = { id: 'v1', name: 'VENUE ONE', isDemo: false }
const TARGET: RoomTransferVenueRow = {
  id: 'v2',
  name: 'VENUE TWO',
  isDemo: false,
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: null,
}
const ROOM: RoomTransferRoomRow = {
  id: 'a1',
  name: 'FUNCTION ROOM',
  venueId: 'v1',
  floorPlanId: null,
  ivvySpaceId: null,
}

const SESSION = {
  user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function transactionImpl(arg: unknown): unknown {
  return typeof arg === 'function'
    ? (arg as (tx: typeof prisma) => unknown)(prisma)
    : Promise.all(arg as unknown[])
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.area.findFirst.mockResolvedValue(null)
  prisma.area.update.mockResolvedValue({})
  prisma.area.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.areaVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.areaVenue.upsert.mockResolvedValue({})
  prisma.areaCombinationItem.findMany.mockResolvedValue([])
  prisma.areaCombinationItem.updateMany.mockResolvedValue({ count: 1 })
  prisma.calendarFeed.findMany.mockResolvedValue([])
  prisma.calendarFeed.updateMany.mockResolvedValue({ count: 1 })
  prisma.calendarEvent.count.mockResolvedValue(0)
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 1 })
  prisma.weatherRule.count.mockResolvedValue(0)
  prisma.weatherRule.updateMany.mockResolvedValue({ count: 1 })
  prisma.booking.count.mockResolvedValue(0)
  prisma.booking.updateMany.mockResolvedValue({ count: 1 })
  prisma.event.count.mockResolvedValue(0)
  prisma.event.updateMany.mockResolvedValue({ count: 1 })
  prisma.floorPlanSetup.count.mockResolvedValue(0)
  prisma.floorPlanSetup.updateMany.mockResolvedValue({ count: 1 })
  prisma.floorPlan.findFirst.mockResolvedValue(null)
  prisma.floorPlan.findMany.mockResolvedValue([])
  prisma.venue.findFirst.mockResolvedValue(null)
  prisma.$transaction.mockImplementation(transactionImpl)
  areaScopeWhereForVenue.mockResolvedValue({ OR: [] })
  recordVenueShareEvent.mockResolvedValue(undefined)
})

function snapshotInput(overrides: { room?: Partial<typeof ROOM>; target?: Partial<RoomTransferVenueRow>; keepSourceAsShare?: boolean; clearIvvyMapping?: boolean } = {}) {
  return {
    room: { ...ROOM, ...(overrides.room ?? {}) },
    sourceVenue: SOURCE,
    targetVenue: { ...TARGET, ...(overrides.target ?? {}) },
    keepSourceAsShare: overrides.keepSourceAsShare ?? false,
    clearIvvyMapping: overrides.clearIvvyMapping ?? false,
  }
}

function planFor(
  overrides: {
    room?: Partial<RoomTransferSnapshot['room']>
    floorPlan?: Partial<RoomTransferSnapshot['floorPlan']>
    feeds?: Partial<RoomTransferSnapshot['feeds']>
    counts?: Partial<RoomTransferSnapshot['counts']>
    ivvy?: Partial<RoomTransferSnapshot['ivvy']>
    combinations?: Partial<RoomTransferSnapshot['combinations']>
  } = {},
  options: { keepSourceAsShare?: boolean; clearIvvyMapping?: boolean } = {},
) {
  return planRoomTransfer({
    room: { id: 'a1', name: 'FUNCTION ROOM', venueId: 'v1', floorPlanId: null, ivvySpaceId: null, ...(overrides.room ?? {}) },
    sourceVenue: { ...SOURCE },
    targetVenue: { id: 'v2', name: 'VENUE TWO', isDemo: false, roomsShareEnabled: true },
    keepSourceAsShare: options.keepSourceAsShare ?? false,
    clearIvvyMapping: options.clearIvvyMapping ?? false,
    floorPlan: { linkedPlanVenueId: null, foreignSetups: 0, ...(overrides.floorPlan ?? {}) },
    feeds: { ids: [], crossVenueFloorPlanIds: [], importedEvents: 0, ...(overrides.feeds ?? {}) },
    counts: { weatherRules: 0, bookings: 0, beoEvents: 0, manualEvents: 0, ...(overrides.counts ?? {}) },
    receivers: [],
    ivvy: { conflictingRoom: null, staleDeletedTargetRoomId: null, ...(overrides.ivvy ?? {}) },
    combinations: { links: [], liveComponentCounts: {}, ...(overrides.combinations ?? {}) },
  })
}

describe('loadRoomForTransfer / loadTransferVenue', () => {
  it('selects only the fields the planner needs', async () => {
    prisma.area.findFirst.mockResolvedValue(ROOM)
    await expect(loadRoomForTransfer('a1')).resolves.toEqual(ROOM)
    expect(prisma.area.findFirst).toHaveBeenCalledWith({
      where: { id: 'a1', deletedAt: null },
      select: { id: true, name: true, venueId: true, floorPlanId: true, ivvySpaceId: true },
    })

    prisma.venue.findFirst.mockResolvedValue(TARGET)
    await expect(loadTransferVenue('v2')).resolves.toEqual(TARGET)
    expect(prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2' } }),
    )
  })
})

describe('buildRoomTransferSnapshot', () => {
  it('counts moves and detaches, and clears cross-venue feed table plans', async () => {
    prisma.calendarFeed.findMany.mockResolvedValue([
      { id: 'f1', floorPlanId: 'p1' },
      { id: 'f2', floorPlanId: 'p2' },
    ])
    prisma.floorPlan.findMany.mockResolvedValue([
      { id: 'p1', venueId: 'v1', deletedAt: null },
      { id: 'p2', venueId: 'v2', deletedAt: null },
    ])
    prisma.calendarEvent.count.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      'feedId' in args.where ? 4 : 3,
    )
    prisma.weatherRule.count.mockResolvedValue(1)
    prisma.booking.count.mockResolvedValue(2)
    prisma.event.count.mockResolvedValue(1)
    prisma.areaVenue.findMany.mockResolvedValue([
      { venueId: 'v3', isActive: true, venue: { name: 'VENUE THREE' } },
    ])

    const snapshot = await buildRoomTransferSnapshot(snapshotInput())

    expect(snapshot.targetVenue).toMatchObject({
      id: 'v2',
      name: 'VENUE TWO',
      roomsShareEnabled: true,
    })
    expect(snapshot.feeds).toEqual({
      ids: ['f1', 'f2'],
      crossVenueFloorPlanIds: ['f1'],
      importedEvents: 4,
    })
    expect(snapshot.counts).toEqual({ weatherRules: 1, bookings: 2, beoEvents: 1, manualEvents: 3 })
    expect(snapshot.receivers).toEqual([
      { venueId: 'v3', name: 'VENUE THREE', isActive: true },
    ])
    expect(prisma.areaVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: { notIn: ['v1', 'v2'] }, isOwner: false }),
      }),
    )
    expect(prisma.floorPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['p1', 'p2'] } } }),
    )
  })

  it('turns target sharing off when the target venue disabled ROOMS sharing', async () => {
    const snapshot = await buildRoomTransferSnapshot(
      snapshotInput({ target: { sharingEnabled: false } }),
    )
    expect(snapshot.targetVenue.roomsShareEnabled).toBe(false)
  })

  it('reads the room table plan venue and foreign setup count', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue({ venueId: 'v1', deletedAt: null })
    prisma.floorPlanSetup.count.mockResolvedValue(2)
    const snapshot = await buildRoomTransferSnapshot(
      snapshotInput({ room: { floorPlanId: 'p1' } }),
    )
    expect(snapshot.floorPlan).toEqual({ linkedPlanVenueId: 'v1', foreignSetups: 2 })
    expect(prisma.floorPlanSetup.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ floorPlan: { venueId: { not: 'v2' } } }),
      }),
    )
  })

  it('detects a live iVvy conflict, a stale deleted row, and skips the check when clearing', async () => {
    prisma.area.findFirst.mockResolvedValue({ id: 'x1', name: 'BALLROOM', deletedAt: null })
    const conflict = await buildRoomTransferSnapshot(snapshotInput({ room: { ivvySpaceId: 5 } }))
    expect(conflict.ivvy).toEqual({
      conflictingRoom: { id: 'x1', name: 'BALLROOM' },
      staleDeletedTargetRoomId: null,
    })
    expect(prisma.area.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v2', ivvySpaceId: 5 },
      select: { id: true, name: true, deletedAt: true },
    })

    prisma.area.findFirst.mockResolvedValue({ id: 'dead', name: 'OLD', deletedAt: new Date() })
    const stale = await buildRoomTransferSnapshot(snapshotInput({ room: { ivvySpaceId: 5 } }))
    expect(stale.ivvy).toEqual({ conflictingRoom: null, staleDeletedTargetRoomId: 'dead' })

    vi.clearAllMocks()
    prisma.calendarFeed.findMany.mockResolvedValue([])
    prisma.floorPlanSetup.count.mockResolvedValue(0)
    prisma.weatherRule.count.mockResolvedValue(0)
    prisma.booking.count.mockResolvedValue(0)
    prisma.event.count.mockResolvedValue(0)
    prisma.calendarEvent.count.mockResolvedValue(0)
    prisma.areaVenue.findMany.mockResolvedValue([])
    prisma.areaCombinationItem.findMany.mockResolvedValue([])
    const cleared = await buildRoomTransferSnapshot(
      snapshotInput({ room: { ivvySpaceId: 5 }, clearIvvyMapping: true }),
    )
    expect(cleared.ivvy).toEqual({ conflictingRoom: null, staleDeletedTargetRoomId: null })
    expect(prisma.area.findFirst).not.toHaveBeenCalled()
  })

  it('keeps combination links whose other room is visible to the target (owned or shared)', async () => {
    prisma.areaCombinationItem.findMany
      .mockResolvedValueOnce([
        {
          id: 'l1',
          combinationAreaId: 'a1',
          componentAreaId: 'c1',
          combinationArea: { id: 'a1', name: 'FUNCTION ROOM', venueId: 'v1', deletedAt: null },
          componentArea: { id: 'c1', name: 'MAIN DINING', venueId: 'v2', deletedAt: null },
        },
        {
          id: 'l2',
          combinationAreaId: 'r1',
          componentAreaId: 'a1',
          combinationArea: { id: 'r1', name: 'RESTAURANT', venueId: 'v1', deletedAt: null },
          componentArea: { id: 'a1', name: 'FUNCTION ROOM', venueId: 'v1', deletedAt: null },
        },
        {
          id: 'l3',
          combinationAreaId: 'a1',
          componentAreaId: 'c3',
          combinationArea: { id: 'a1', name: 'FUNCTION ROOM', venueId: 'v1', deletedAt: null },
          componentArea: { id: 'c3', name: 'DECK', venueId: 'v3', deletedAt: null },
        },
      ])
      .mockResolvedValueOnce([
        { combinationAreaId: 'a1' },
        { combinationAreaId: 'a1' },
        { combinationAreaId: 'r1' },
        { combinationAreaId: 'r1' },
      ])
    prisma.area.findMany.mockResolvedValue([{ id: 'r1' }])

    const snapshot = await buildRoomTransferSnapshot(snapshotInput())

    expect(areaScopeWhereForVenue).toHaveBeenCalledWith('v2')
    expect(snapshot.combinations.links).toEqual([
      expect.objectContaining({ id: 'l1', otherVisibleToTarget: true }),
      expect.objectContaining({ id: 'l2', otherVisibleToTarget: true }),
      expect.objectContaining({ id: 'l3', otherVisibleToTarget: false }),
    ])
    expect(snapshot.combinations.liveComponentCounts).toEqual({ a1: 2, r1: 2 })
  })
})

describe('executeRoomTransfer', () => {
  it('runs one transaction: moves ownership + owner link, detaches source rows, then writes the TRANSFER audit', async () => {
    const plan = planFor({ counts: { bookings: 2, beoEvents: 1, manualEvents: 1, weatherRules: 1 } })

    const result = await executeRoomTransfer(plan, SESSION)

    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { venueId: 'v2' },
    })
    // Old owner loses access by default.
    expect(prisma.areaVenue.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', venueId: 'v1', deletedAt: null },
      data: { isOwner: false, deletedAt: expect.any(Date), isActive: false },
    })
    // Target becomes the owner (reviving a muted/deleted receiver row).
    expect(prisma.areaVenue.upsert).toHaveBeenCalledWith({
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v2' } },
      update: { isOwner: true, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v2', isOwner: true },
    })
    expect(prisma.floorPlanSetup.updateMany).toHaveBeenCalledWith({
      where: { areaId: 'a1', deletedAt: null, floorPlan: { venueId: { not: 'v2' } } },
      data: { areaId: null },
    })
    expect(prisma.calendarFeed.updateMany).not.toHaveBeenCalled()
    expect(prisma.weatherRule.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', areaId: 'a1', deletedAt: null },
      data: { venueId: 'v2' },
    })
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', areaId: 'a1', deletedAt: null },
      data: { areaId: null },
    })
    expect(prisma.event.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', areaId: 'a1', deletedAt: null },
      data: { areaId: null },
    })
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', areaId: 'a1', deletedAt: null, source: 'MANUAL' },
      data: { areaId: null },
    })
    expect(prisma.areaCombinationItem.updateMany).not.toHaveBeenCalled()

    expect(recordVenueShareEvent).toHaveBeenCalledTimes(1)
    expect(recordVenueShareEvent).toHaveBeenCalledWith({
      sourceVenueId: 'v1',
      targetVenueId: 'v2',
      scope: 'ROOMS',
      action: 'TRANSFER',
      itemCount: 1,
      reason: plan.auditReason,
      session: SESSION,
    })
    expect(result).toMatchObject({
      roomId: 'a1',
      fromVenueId: 'v1',
      toVenueId: 'v2',
      keepSourceAsShare: false,
      movedWeatherRules: 1,
      detachedBookings: 2,
      detachedBeoEvents: 1,
      detachedManualEvents: 1,
      clearedFloorPlan: false,
      clearedIvvyMapping: false,
    })
  })

  it('keeps the source as a shared venue, clears the floor plan + ivvy space, moves feeds/events and detaches links', async () => {
    const plan = planFor(
      {
        room: { floorPlanId: 'p1', ivvySpaceId: 5 },
        floorPlan: { linkedPlanVenueId: 'v1', foreignSetups: 2 },
        feeds: { ids: ['f1'], crossVenueFloorPlanIds: ['f1'], importedEvents: 3 },
        combinations: {
          links: [
            {
              id: 'l1',
              combinationAreaId: 'r1',
              componentAreaId: 'a1',
              combinationName: 'RESTAURANT',
              componentName: 'FUNCTION ROOM',
              otherVisibleToTarget: false,
            },
          ],
          liveComponentCounts: { r1: 2 },
        },
      },
      { keepSourceAsShare: true, clearIvvyMapping: true },
    )

    const result = await executeRoomTransfer(plan, SESSION)

    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { venueId: 'v2', floorPlanId: null, ivvySpaceId: null },
    })
    expect(prisma.areaVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.areaVenue.upsert).toHaveBeenNthCalledWith(1, {
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v1' } },
      update: { isOwner: false, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v1', isOwner: false },
    })
    expect(prisma.areaVenue.upsert).toHaveBeenNthCalledWith(2, {
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v2' } },
      update: { isOwner: true, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v2', isOwner: true },
    })
    expect(prisma.calendarFeed.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: { in: ['f1'] }, deletedAt: null },
      data: { venueId: 'v2' },
    })
    expect(prisma.calendarFeed.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: ['f1'] }, deletedAt: null },
      data: { floorPlanId: null },
    })
    expect(prisma.calendarEvent.updateMany).toHaveBeenCalledWith({
      where: { feedId: { in: ['f1'] }, deletedAt: null },
      data: { venueId: 'v2' },
    })
    expect(prisma.areaCombinationItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['l1'] }, deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(result).toMatchObject({
      keepSourceAsShare: true,
      movedFeeds: 1,
      movedImportedEvents: 3,
      clearedFloorPlan: true,
      detachedSetups: 2,
      clearedFeedFloorPlans: 1,
      clearedIvvyMapping: true,
      combinationLinksKept: 0,
      combinationLinksDetached: 1,
      combinationsAffected: 1,
      incomplete: ['RESTAURANT'],
    })
  })

  it('clears a stale deleted target room holding the unique iVvy key before moving the room', async () => {
    const plan = planFor({ room: { ivvySpaceId: 5 }, ivvy: { staleDeletedTargetRoomId: 'dead' } })

    await executeRoomTransfer(plan, SESSION)

    expect(prisma.area.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'dead' },
      data: { ivvySpaceId: null },
    })
    expect(prisma.area.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'a1' },
      data: { venueId: 'v2' },
    })
  })

  it('never writes the audit when the transaction throws', async () => {
    const plan = planFor()
    prisma.$transaction.mockRejectedValueOnce(new Error('boom'))

    await expect(executeRoomTransfer(plan, SESSION)).rejects.toThrow('boom')
    expect(recordVenueShareEvent).not.toHaveBeenCalled()
  })
})
