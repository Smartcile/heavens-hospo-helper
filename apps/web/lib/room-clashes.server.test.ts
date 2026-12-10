import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => {
  const model = () => ({
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  })
  return {
    prisma: {
      calendarEvent: model(),
      roomClash: model(),
      area: model(),
      areaCombinationItem: model(),
      floorPlanSetup: model(),
      booking: model(),
      event: model(),
      venue: model(),
      $transaction: vi.fn(),
    },
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  acknowledgeRoomClash,
  listRoomClashes,
  scanRoomClashes,
} from './room-clashes.server'
import { clashSignature } from './room-clashes'

const NOW = new Date('2026-12-01T00:00:00Z')
const AREAS = [
  { id: 'restaurant', name: 'RESTAURANT', deletedAt: null },
  { id: 'main', name: 'MAIN DINING', deletedAt: null },
  { id: 'bar', name: 'BAR', deletedAt: null },
  { id: 'deck', name: 'DECK', deletedAt: null },
]
const LINKS = [
  {
    combinationAreaId: 'restaurant',
    componentAreaId: 'main',
    deletedAt: null,
    combinationArea: AREAS[0],
    componentArea: AREAS[1],
  },
  {
    combinationAreaId: 'restaurant',
    componentAreaId: 'bar',
    deletedAt: null,
    combinationArea: AREAS[0],
    componentArea: AREAS[2],
  },
]

const IVVY = {
  id: 'ce1',
  uid: 'ivvy-session-55-900',
  title: 'SMITH WEDDING',
  startsAt: new Date('2026-12-12T18:00:00Z'),
  endsAt: new Date('2026-12-12T23:00:00Z'),
  allDay: false,
  areaId: 'restaurant',
  source: 'IVVY',
  deletedAt: null,
  area: { id: 'restaurant', name: 'RESTAURANT' },
}

const BOOKING = {
  id: 'b1',
  contactName: 'JONES',
  date: new Date('2026-12-12T00:00:00Z'),
  startTime: '19:00',
  endTime: '21:00',
  status: 'CONFIRMED',
  areaId: 'main',
  venueId: 'v1',
  seatingSetupId: null,
  deletedAt: null,
  service: { tablePlanSetup: null },
  venue: { name: 'VENUE ONE' },
}

const SIGNATURE = clashSignature({
  ivvyUid: 'ivvy-session-55-900',
  ivvyAreaId: 'restaurant',
  ivvyStartMs: Date.UTC(2026, 11, 12, 18, 0),
  ivvyEndMs: Date.UTC(2026, 11, 12, 23, 0),
  localKind: 'BOOKING',
  localId: 'b1',
  localAreaId: 'main',
  localStartMs: Date.UTC(2026, 11, 12, 19, 0),
  localEndMs: Date.UTC(2026, 11, 12, 21, 0),
})

function clashRow(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    ivvyEventId: 'ce1',
    ivvyKind: 'SESSION',
    ivvyBookingId: 55,
    localKind: 'BOOKING',
    localId: 'b1',
    localVenueId: 'v1',
    ivvyAreaId: 'restaurant',
    localAreaId: 'main',
    startsAt: new Date('2026-12-12T18:00:00Z'),
    endsAt: new Date('2026-12-12T23:00:00Z'),
    signature: SIGNATURE,
    status: 'OPEN',
    detectedAt: new Date('2026-12-01T00:00:00Z'),
    lastSeenAt: new Date('2026-12-01T00:00:00Z'),
    acknowledgedAt: null,
    acknowledgedById: null,
    acknowledgedByName: null,
    resolvedAt: null,
    resolution: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    deletedAt: null,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.calendarEvent.findMany.mockResolvedValue([IVVY])
  prisma.roomClash.findMany.mockResolvedValue([])
  prisma.roomClash.create.mockResolvedValue({})
  prisma.roomClash.update.mockResolvedValue({})
  prisma.roomClash.updateMany.mockResolvedValue({ count: 1 })
  prisma.area.findMany.mockResolvedValue(AREAS)
  prisma.areaCombinationItem.findMany.mockResolvedValue(LINKS)
  prisma.floorPlanSetup.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([BOOKING])
  prisma.event.findMany.mockResolvedValue([])
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: typeof prisma) => unknown)(prisma) : Promise.all(arg as []),
  )
})

describe('scanRoomClashes', () => {
  it('uses the batched family-scoped reads and creates one OPEN row', async () => {
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })

    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, source: 'IVVY', areaId: { not: null } },
      }),
    )
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['restaurant'] } } }),
    )
    expect(prisma.areaCombinationItem.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.booking.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.event.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.roomClash.findMany).toHaveBeenCalledWith({ where: { venueId: 'v1' } })
    expect(prisma.roomClash.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        ivvyEventId: 'ce1',
        ivvyKind: 'SESSION',
        ivvyBookingId: 55,
        localKind: 'BOOKING',
        localId: 'b1',
        localVenueId: 'v1',
        ivvyAreaId: 'restaurant',
        localAreaId: 'main',
        status: 'OPEN',
        signature: SIGNATURE,
        detectedAt: NOW,
        lastSeenAt: NOW,
      }),
    })
    expect(result).toEqual({ open: 1, created: 1, resolved: 0 })
  })

  it('creates and resolves only for reliable kinds', async () => {
    // A clean blockout fetch must not create a session clash.
    const noCreate = await scanRoomClashes('v1', { reliableKinds: ['BLOCKOUT'], now: NOW })
    expect(prisma.roomClash.create).not.toHaveBeenCalled()
    expect(noCreate).toEqual({ open: 0, created: 0, resolved: 0 })

    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    const untouched = await scanRoomClashes('v1', { reliableKinds: ['BLOCKOUT'], now: NOW })
    expect(prisma.roomClash.update).not.toHaveBeenCalled()
    expect(untouched).toEqual({ open: 1, created: 0, resolved: 0 })
  })

  it('does nothing when the whole run is unreliable', async () => {
    const result = await scanRoomClashes('v1', { reliableKinds: [], now: NOW })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.roomClash.create).not.toHaveBeenCalled()
    expect(prisma.roomClash.update).not.toHaveBeenCalled()
    expect(result).toEqual({ open: 0, created: 0, resolved: 0 })
  })

  it('keeps an acknowledgement while the signature is unchanged', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({ acknowledgedAt: new Date('2026-11-20T00:00:00Z'), acknowledgedByName: 'ADMIN' }),
    ])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })

    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { lastSeenAt: NOW, deletedAt: null },
    })
    expect(prisma.roomClash.update.mock.calls[0][0].data).not.toHaveProperty('acknowledgedAt')
    expect(result.open).toBe(1)
  })

  it('clears the acknowledgement and reopens when the signature changes', async () => {
    prisma.roomClash.findMany.mockResolvedValue([clashRow({ signature: 'old' })])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })

    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: expect.objectContaining({
        status: 'OPEN',
        signature: SIGNATURE,
        detectedAt: NOW,
        acknowledgedAt: null,
        acknowledgedById: null,
        acknowledgedByName: null,
        resolvedAt: null,
        resolution: null,
        deletedAt: null,
      }),
    })
    expect(result.created).toBe(1)
  })

  it('revives a resolved row on a re-clash', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({
        status: 'RESOLVED',
        resolvedAt: new Date('2026-11-01T00:00:00Z'),
        resolution: 'LOCAL_GONE',
        acknowledgedAt: new Date('2026-11-01T00:00:00Z'),
      }),
    ])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: expect.objectContaining({
        status: 'OPEN',
        detectedAt: NOW,
        resolvedAt: null,
        resolution: null,
      }),
    })
    expect(result.created).toBe(1)
  })

  it('does not resurrect an acknowledged past clash while the signature is unchanged', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({
        status: 'RESOLVED',
        resolution: 'ACKNOWLEDGED_PAST',
        acknowledgedAt: new Date('2026-11-30T00:00:00Z'),
        acknowledgedById: 'u1',
        acknowledgedByName: 'ADMIN ONE',
        resolvedAt: new Date('2026-11-30T00:00:00Z'),
      }),
    ])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })

    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { lastSeenAt: NOW },
    })
    expect(prisma.roomClash.update.mock.calls[0][0].data).not.toHaveProperty('status')
    expect(result).toEqual({ open: 0, created: 0, resolved: 0 })
  })

  it('revives an acknowledged past clash when the signature changes', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({
        status: 'RESOLVED',
        resolution: 'ACKNOWLEDGED_PAST',
        signature: 'old',
        acknowledgedAt: new Date('2026-11-30T00:00:00Z'),
        resolvedAt: new Date('2026-11-30T00:00:00Z'),
      }),
    ])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: expect.objectContaining({
        status: 'OPEN',
        signature: SIGNATURE,
        detectedAt: NOW,
        acknowledgedAt: null,
        resolution: null,
      }),
    })
    expect(result.created).toBe(1)
  })

  it('loads a previous-day overnight booking for a next-day iVvy row', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        ...IVVY,
        startsAt: new Date('2026-12-13T00:00:00Z'),
        endsAt: new Date('2026-12-13T02:00:00Z'),
      },
    ])
    prisma.booking.findMany.mockResolvedValue([
      {
        ...BOOKING,
        date: new Date('2026-12-12T00:00:00Z'),
        startTime: '22:00',
        endTime: '01:00',
      },
    ])

    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })

    // The SQL prefilter mirrors #305: one day before the first iVvy day.
    expect(prisma.booking.findMany.mock.calls[0][0].where.date.gte).toEqual(
      new Date('2026-12-12T00:00:00Z'),
    )
    expect(prisma.event.findMany.mock.calls[0][0].where.eventDate.gte).toEqual(
      new Date('2026-12-12T00:00:00Z'),
    )
    expect(prisma.roomClash.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ivvyEventId: 'ce1', localId: 'b1' }),
    })
    expect(result.created).toBe(1)
    expect(result.open).toBe(1)
  })

  it('mutates only room-clash rows — never a booking, event or calendar row', async () => {
    await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    for (const model of [prisma.booking, prisma.event, prisma.calendarEvent]) {
      expect(model.create).not.toHaveBeenCalled()
      expect(model.update).not.toHaveBeenCalled()
      expect(model.updateMany).not.toHaveBeenCalled()
    }
    expect(prisma.roomClash.create).toHaveBeenCalled()
  })

  it('resolves a gone local booking (LOCAL_GONE)', async () => {
    prisma.booking.findMany.mockResolvedValue([])
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'LOCAL_GONE' },
    })
    expect(result.resolved).toBe(1)
  })

  it('resolves a cancelled local booking (LOCAL_EXCLUDED)', async () => {
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, status: 'CANCELLED' }])
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'LOCAL_EXCLUDED' },
    })
  })

  it('resolves a swept iVvy row (IVVY_GONE)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([])
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'IVVY_GONE' },
    })
  })

  it('resolves a moved local booking (NO_OVERLAP) and never uses PAST', async () => {
    prisma.booking.findMany.mockResolvedValue([
      { ...BOOKING, startTime: '23:00', endTime: '23:59' },
    ])
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'NO_OVERLAP' },
    })
    expect(JSON.stringify(prisma.roomClash.update.mock.calls)).not.toContain('PAST')
  })

  it('revives the row on a unique-key race instead of throwing', async () => {
    prisma.roomClash.create.mockRejectedValue({ code: 'P2002' })
    const result = await scanRoomClashes('v1', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.roomClash.update).toHaveBeenCalledWith({
      where: {
        venueId_ivvyEventId_localKind_localId: {
          venueId: 'v1',
          ivvyEventId: 'ce1',
          localKind: 'BOOKING',
          localId: 'b1',
        },
      },
      data: { lastSeenAt: NOW, deletedAt: null },
    })
    expect(result.created).toBe(1)
  })

  it('writes the target venue even when the local record is shared from another venue', async () => {
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, venueId: 'v2' }])
    await scanRoomClashes('v-target', { reliableKinds: ['SESSION'], now: NOW })
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }),
    )
    expect(prisma.roomClash.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v-target', localVenueId: 'v2' }),
    })
  })
})

describe('listRoomClashes', () => {
  it('returns one empty payload for a venue with no open rows', async () => {
    const result = await listRoomClashes('v1', { now: NOW })
    expect(result).toEqual({ count: 0, unacknowledged: 0, truncated: false, items: [] })
    expect(prisma.calendarEvent.findMany).not.toHaveBeenCalled()
  })

  it('keeps a past clash OPEN and visible until it is acknowledged', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({
        startsAt: new Date('2020-01-01T18:00:00Z'),
        endsAt: new Date('2020-01-01T23:00:00Z'),
      }),
    ])
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        ...IVVY,
        startsAt: new Date('2020-01-01T18:00:00Z'),
        endsAt: new Date('2020-01-01T23:00:00Z'),
      },
    ])
    prisma.booking.findMany.mockResolvedValue([
      { ...BOOKING, date: new Date('2020-01-01T00:00:00Z') },
    ])

    const result = await listRoomClashes('v1', { now: NOW })
    expect(result.count).toBe(1)
    expect(result.items[0].ivvy.title).toBe('SMITH WEDDING')
    expect(prisma.roomClash.updateMany).not.toHaveBeenCalled()
  })

  it('resolves an open row whose iVvy event was swept', async () => {
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    prisma.calendarEvent.findMany.mockResolvedValue([])
    const result = await listRoomClashes('v1', { now: NOW })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'IVVY_GONE' },
    })
    expect(result).toEqual({ count: 0, unacknowledged: 0, truncated: false, items: [] })
  })

  it('resolves a local booking once it is cancelled', async () => {
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, status: 'CANCELLED' }])
    await listRoomClashes('v1', { now: NOW })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'LOCAL_EXCLUDED' },
    })
  })

  it('resolves a room move out of the family (NO_OVERLAP)', async () => {
    prisma.roomClash.findMany.mockResolvedValue([clashRow()])
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, areaId: 'deck' }])
    await listRoomClashes('v1', { now: NOW })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: NOW, resolution: 'NO_OVERLAP' },
    })
  })

  it('projects rows, sorts acknowledged last and names the owning venue', async () => {
    prisma.roomClash.findMany.mockResolvedValue([
      clashRow({ id: 'acked', acknowledgedAt: new Date('2026-11-30T00:00:00Z') }),
      clashRow({ id: 'fresh' }),
    ])
    prisma.booking.findMany.mockResolvedValue([{ ...BOOKING, venueId: 'v2', venue: { name: 'VENUE TWO' } }])

    const result = await listRoomClashes('v1', { now: NOW, accessibleVenueIds: ['v1'] })

    expect(result.count).toBe(2)
    expect(result.unacknowledged).toBe(1)
    expect(result.items.map((item) => item.id)).toEqual(['fresh', 'acked'])
    expect(result.items[0]).toMatchObject({
      roomName: 'RESTAURANT',
      ivvy: {
        title: 'SMITH WEDDING',
        href: '/admin/calendar?month=2026-12&day=2026-12-12',
      },
      local: {
        kind: 'BOOKING',
        title: 'JONES',
        venueName: 'VENUE TWO',
        canOpen: false,
        href: '/admin/ops?tab=bookings&date=2026-12-12',
      },
    })
  })

  it('caps the widget at 50 rows and reports truncation', async () => {
    const rows = Array.from({ length: 51 }, (_, i) =>
      clashRow({ id: `c${i}`, localId: `b${i}`, signature: `sig-${i}` }),
    )
    const bookings = Array.from({ length: 51 }, (_, i) => ({ ...BOOKING, id: `b${i}` }))
    prisma.roomClash.findMany.mockResolvedValue(rows)
    prisma.booking.findMany.mockResolvedValue(bookings)

    const result = await listRoomClashes('v1', { now: NOW })
    expect(result.count).toBe(51)
    expect(result.truncated).toBe(true)
    expect(result.items).toHaveLength(50)
  })
})

describe('acknowledgeRoomClash', () => {
  it('ACKs a live/future clash as a stamp only (still OPEN)', async () => {
    prisma.roomClash.findFirst.mockResolvedValue({
      id: 'c1',
      status: 'OPEN',
      startsAt: new Date('2026-12-12T18:00:00Z'),
      endsAt: new Date('2026-12-12T23:00:00Z'),
    })
    const result = await acknowledgeRoomClash(
      'v1',
      'c1',
      'ACK',
      { id: 'u1', name: 'ADMIN ONE' },
      new Date('2026-12-01T00:00:00Z'),
    )

    expect(result).toMatchObject({ ok: true, action: 'ACK', resolvedPast: false })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v1', status: 'OPEN' },
      data: {
        acknowledgedAt: new Date('2026-12-01T00:00:00Z'),
        acknowledgedById: 'u1',
        acknowledgedByName: 'ADMIN ONE',
      },
    })
    expect(prisma.roomClash.updateMany.mock.calls[0][0].data).not.toHaveProperty('status')
  })

  it('ACKs a past clash by resolving it with ACKNOWLEDGED_PAST', async () => {
    prisma.roomClash.findFirst.mockResolvedValue({
      id: 'c1',
      status: 'OPEN',
      startsAt: new Date('2026-11-01T18:00:00Z'),
      endsAt: new Date('2026-11-01T23:00:00Z'),
    })
    const result = await acknowledgeRoomClash(
      'v1',
      'c1',
      'ACK',
      { id: 'u1', name: 'ADMIN ONE' },
      new Date('2026-12-01T00:00:00Z'),
    )

    expect(result).toMatchObject({ ok: true, action: 'ACK', resolvedPast: true })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v1', status: 'OPEN' },
      data: expect.objectContaining({
        status: 'RESOLVED',
        resolution: 'ACKNOWLEDGED_PAST',
        resolvedAt: new Date('2026-12-01T00:00:00Z'),
      }),
    })
  })

  it('UNACKs an open row', async () => {
    prisma.roomClash.findFirst.mockResolvedValue({ id: 'c1', status: 'OPEN', startsAt: NOW, endsAt: null })
    const result = await acknowledgeRoomClash('v1', 'c1', 'UNACK')
    expect(result).toMatchObject({ ok: true, action: 'UNACK' })
    expect(prisma.roomClash.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v1', status: 'OPEN' },
      data: { acknowledgedAt: null, acknowledgedById: null, acknowledgedByName: null },
    })
  })

  it('409s a resolved row and 404s a missing one', async () => {
    prisma.roomClash.findFirst.mockResolvedValue({ id: 'c1', status: 'RESOLVED', startsAt: NOW, endsAt: null })
    expect(await acknowledgeRoomClash('v1', 'c1', 'ACK')).toEqual({ ok: false, reason: 'RESOLVED' })
    expect(prisma.roomClash.updateMany).not.toHaveBeenCalled()

    prisma.roomClash.findFirst.mockResolvedValue(null)
    expect(await acknowledgeRoomClash('v1', 'missing', 'ACK')).toEqual({
      ok: false,
      reason: 'NOT_FOUND',
    })
  })
})
