import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const { prisma, scanRoomClashes } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    ivvyIntegration: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    area: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    calendarEvent: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    ivvyBeo: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    event: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
  scanRoomClashes: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/room-clashes.server', () => ({ scanRoomClashes }))

import {
  createIvvyClient,
  importIvvyBookingToEvent,
  ivvyBookingInVenue,
  ivvyBookingPanel,
  ivvyConfigView,
  ivvyVenueContext,
  IvvyApiError,
  refreshIvvyBeos,
  resetIvvyDailyAttempts,
  runIvvySyncAll,
  syncIvvyVenue,
  testIvvyConnection,
  type IvvyClient,
} from './ivvy.server'
import { ivvyDateRangeFilter, ivvyErrorInfo } from './ivvy'
import { storageDir } from './storage'

const NOW = new Date('2026-12-01T00:00:00Z')

const VENUE = {
  id: 'v1',
  name: 'VENUE ONE',
  timezone: 'Pacific/Auckland',
  sharingEnabled: false,
  sharedIvvyVenueId: null,
  sharedIvvyVenue: null,
}

const INTEGRATION = {
  id: 'i1',
  venueId: 'v1',
  host: 'api.ap-southeast-2.ivvy.com',
  ivvyVenueId: 10,
  apiKey: 'KEY',
  apiSecret: 'SECRET',
  isActive: true,
  syncPastDays: 30,
  syncFutureDays: 365,
  includeStatuses: [1, 2, 3, 5],
  lastSyncAt: null,
  lastError: null,
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
}

// Documented booking-list payload (trimmed): `currentStatus` + nested contact.
const BOOKING = {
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

// Documented booking-session payload (trimmed): startDate/endDate + times, pax
// in the attendee counts.
const SESSION = {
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

function page(rows: unknown[]) {
  return { rows: rows as never[], totalResults: rows.length }
}

function emptyClient(): IvvyClient {
  return {
    getVenueList: vi.fn(async () => page([{ id: 10, name: 'iVvy Venue' }])),
    getBookingList: vi.fn(async () => page([])),
    getBookingSessionList: vi.fn(async () => page([])),
    getSpaceBlockoutList: vi.fn(async () => page([])),
    getFunctionSpaceList: vi.fn(async () => page([])),
    getBookingBeoList: vi.fn(async () => page([])),
    downloadBeo: vi.fn(async () => Buffer.from('%PDF-1.4 test')),
  }
}

let uploadRoot: string

beforeEach(() => {
  vi.clearAllMocks()
  resetIvvyDailyAttempts()
  uploadRoot = mkdtempSync(join(tmpdir(), 'ivvy-test-'))
  process.env.UPLOAD_PATH = uploadRoot

  prisma.venue.findFirst.mockResolvedValue(VENUE)
  prisma.venue.findMany.mockResolvedValue([])
  prisma.ivvyIntegration.findUnique.mockResolvedValue(INTEGRATION)
  prisma.ivvyIntegration.update.mockResolvedValue(INTEGRATION)
  prisma.ivvyIntegration.findMany.mockResolvedValue([{ venueId: 'v1', lastSyncAt: null }])
  prisma.area.findMany.mockResolvedValue([{ id: 'a7', name: 'BALLROOM', ivvySpaceId: 7 }])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.calendarEvent.upsert.mockResolvedValue({ id: 'ce1' })
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 0 })
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.calendarEvent.findFirst.mockResolvedValue(null)
  prisma.calendarEvent.count.mockResolvedValue(0)
  prisma.ivvyBeo.findMany.mockResolvedValue([])
  prisma.ivvyBeo.findFirst.mockResolvedValue(null)
  prisma.ivvyBeo.upsert.mockResolvedValue({ id: 'b1' })
  prisma.ivvyBeo.update.mockResolvedValue({ id: 'b1' })
  prisma.ivvyBeo.updateMany.mockResolvedValue({ count: 0 })
  prisma.event.findFirst.mockResolvedValue(null)
  prisma.event.create.mockResolvedValue({ id: 'e-new' })
  prisma.event.update.mockResolvedValue({ id: 'e-old' })
  scanRoomClashes.mockResolvedValue({ open: 0, created: 0, resolved: 0 })
})

afterEach(() => {
  delete process.env.UPLOAD_PATH
  rmSync(uploadRoot, { recursive: true, force: true })
})

describe('ivvy server — config view', () => {
  it('never returns the API secret', () => {
    const view = ivvyConfigView(INTEGRATION)
    expect(JSON.stringify(view)).not.toContain('SECRET')
    expect(view.hasSecret).toBe(true)
    expect(view.apiKey).not.toBe('KEY')
    expect(Object.keys(view)).not.toContain('apiSecret')
  })

  it('returns safe defaults when nothing is connected', () => {
    expect(ivvyConfigView(null)).toMatchObject({
      host: 'api.ap-southeast-2.ivvy.com',
      hasSecret: false,
      isActive: false,
      includeStatuses: [1, 2, 3, 5],
    })
  })
})

describe('ivvy server — connection resolution', () => {
  it('fails clearly when the consumer link is present but sharing is off', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      ...VENUE,
      sharingEnabled: false,
      sharedIvvyVenueId: 'v2',
      sharedIvvyVenue: {
        id: 'v2',
        name: 'VENUE TWO',
        deletedAt: null,
        isActive: true,
        sharingEnabled: true,
        sharingScopes: null,
      },
    })
    const context = await ivvyVenueContext('v1')
    expect(context.ok).toBe(false)
    if (!context.ok) expect(context.error).toContain('SHARING IS OFF')

    const result = await syncIvvyVenue('v1', { client: emptyClient(), now: NOW })
    expect(result.ok).toBe(false)
    expect(result.errors[0]).toContain('SHARING IS OFF')
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
  })

  it('reads the source venue credentials for a shared consumer', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      ...VENUE,
      id: 'v2',
      sharingEnabled: true,
      sharedIvvyVenueId: 'v1',
      sharedIvvyVenue: {
        id: 'v1',
        name: 'VENUE ONE',
        deletedAt: null,
        isActive: true,
        sharingEnabled: true,
        sharingScopes: null,
      },
    })
    const context = await ivvyVenueContext('v2')
    expect(context.ok).toBe(true)
    if (context.ok) {
      expect(context.context.sourceVenueId).toBe('v1')
      expect(context.context.shared).toBe(true)
    }
  })

  it('fails clearly when the SOURCE venue switched the IVVY scope off (#322)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      ...VENUE,
      id: 'v2',
      sharingEnabled: true,
      sharedIvvyVenueId: 'v1',
      sharedIvvyVenue: {
        id: 'v1',
        name: 'VENUE ONE',
        deletedAt: null,
        isActive: true,
        sharingEnabled: true,
        sharingScopes: { ivvy: false },
      },
    })
    const context = await ivvyVenueContext('v2')
    expect(context.ok).toBe(false)
    if (!context.ok) expect(context.error).toContain('IS NOT SHARING IVVY')
  })

  it('tests the connection against the configured iVvy venue', async () => {
    const context = await ivvyVenueContext('v1')
    expect(context.ok).toBe(true)
    if (!context.ok) return
    const client = emptyClient()
    const result = await testIvvyConnection(context.context, { client })
    expect(result.venueName).toBe('iVvy Venue')

    vi.mocked(client.getVenueList).mockResolvedValue(page([{ id: 99, name: 'OTHER' }]))
    await expect(testIvvyConnection(context.context, { client })).rejects.toThrow('CANNOT SEE')
  })
})

describe('ivvy server — API errors', () => {
  it('surfaces iVvy specificCode in the message and error shape', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ specificCode: 23002, message: 'Signature does not match' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch
    const client = createIvvyClient(INTEGRATION, fetchImpl)
    await expect(client.getVenueList()).rejects.toThrow('401/23002')
    try {
      await client.getVenueList()
    } catch (e) {
      expect(ivvyErrorInfo(e)).toMatchObject({
        status: 401,
        code: '23002',
        message: expect.stringContaining('401/23002'),
      })
    }
  })

  it('records the specificCode in the sync result and lastError', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockRejectedValue(
      new IvvyApiError('iVvy getBookingList failed (401/23005): denied', 401, '23005'),
    )
    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('401/23005'))).toBe(true)
    expect(prisma.ivvyIntegration.update.mock.calls[0][0].data.lastError).toContain('23005')
  })
})

describe('ivvy server — request bodies', () => {
  function captureClient() {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      bodies.push({ url: String(url), body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ results: [], meta: { totalResults: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    return { bodies, client: createIvvyClient(INTEGRATION, fetchImpl) }
  }

  it('sends perPage and a flat date filter on both list calls', async () => {
    const { bodies, client } = captureClient()
    await client.getBookingList(10, 0, ivvyDateRangeFilter('dateEventStart', '2026-11-03', '2027-12-03'))
    await client.getBookingSessionList(
      10,
      0,
      ivvyDateRangeFilter('startDate', '2026-11-03', '2027-12-03'),
    )

    expect(bodies[0].body).toEqual({
      venueId: 10,
      start: 0,
      perPage: 100,
      filter: {
        dateEventStart__GREATERTHAN: '2026-11-03 00:00:00',
        dateEventStart__LESSTHAN: '2027-12-03 23:59:59',
      },
    })
    expect(bodies[1].body).toEqual({
      venueId: 10,
      start: 0,
      perPage: 100,
      filter: {
        startDate__GREATERTHAN: '2026-11-03 00:00:00',
        startDate__LESSTHAN: '2027-12-03 23:59:59',
      },
      includeBookingDetails: true,
    })
    // Flat keys — never a nested object under the field name.
    expect(Object.keys(bodies[0].body.filter as Record<string, unknown>)).toEqual([
      'dateEventStart__GREATERTHAN',
      'dateEventStart__LESSTHAN',
    ])
  })

  it('sends venueId, start and perPage to the BEO list', async () => {
    const { bodies, client } = captureClient()
    await client.getBookingBeoList(10, 55)
    expect(bodies[0].body).toEqual({
      venueId: 10,
      bookingId: 55,
      start: 0,
      perPage: 100,
      onlyGenerated: false,
    })
  })
})

describe('ivvy server — sync engine', () => {
  it('imports sessions in mapped rooms and reports unmapped spaces', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(
      page([SESSION, { ...SESSION, id: 901, spaceId: 9 }]),
    )
    vi.mocked(client.getFunctionSpaceList).mockResolvedValue(
      page([
        { id: 7, name: 'Ballroom' },
        { id: 9, name: 'Terrace' },
      ]),
    )

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    expect(result.imported).toBe(1)
    expect(result.sessions).toBe(1)
    expect(result.unmappedSpaces).toEqual([{ id: 9, name: 'Terrace' }])
    expect(result.roomsMapped).toBe(true)
    expect(result.warning).toBeUndefined()

    const upsert = prisma.calendarEvent.upsert.mock.calls[0][0]
    expect(upsert.create).toMatchObject({
      venueId: 'v1',
      source: 'IVVY',
      uid: 'ivvy-session-55-900',
      title: 'SMITH WEDDING',
      areaId: 'a7',
      pax: 120,
    })
    expect(upsert.create.description).toContain('STATUS: CONFIRMED')

    // Clean datasets sweep their own uids only.
    const sweeps = prisma.calendarEvent.updateMany.mock.calls.map((c) => c[0].where.uid.startsWith)
    expect(sweeps).toContain('ivvy-session-')
    expect(sweeps).toContain('ivvy-blockout-')
  })

  it('excludes spaces mapped to visible shared-in rooms from unmappedSpaces (#456)', async () => {
    prisma.area.findMany
      .mockResolvedValueOnce([{ id: 'a7', name: 'BALLROOM', ivvySpaceId: 7 }])
      .mockResolvedValueOnce([{ id: 'a8', name: 'SHARED ROOM', ivvySpaceId: 8 }])
    prisma.areaVenue.findMany.mockResolvedValue([{ area: { venueId: 'v2' } }])
    prisma.venue.findMany.mockResolvedValue([
      {
        id: 'v2',
        name: 'VENUE TWO',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: null,
        sharedWooVenueId: null,
        sharedIvvyVenueId: null,
        sharedSwiftPosVenueId: null,
        sharedLocationVenueId: null,
      },
    ])
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(
      page([
        SESSION,
        { ...SESSION, id: 901, spaceId: 9 },
        { ...SESSION, id: 902, spaceId: 8 },
      ]),
    )
    vi.mocked(client.getFunctionSpaceList).mockResolvedValue(
      page([
        { id: 7, name: 'Ballroom' },
        { id: 8, name: 'Shared Room' },
        { id: 9, name: 'Terrace' },
      ]),
    )

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    // Own-rooms-only import is unchanged — the shared room's space is not imported.
    expect(result.imported).toBe(1)
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.calendarEvent.upsert.mock.calls[0][0].create).toMatchObject({
      areaId: 'a7',
      uid: 'ivvy-session-55-900',
    })
    expect(result.unmappedSpaces).toEqual([{ id: 9, name: 'Terrace' }])
    const sharedWhere = prisma.area.findMany.mock.calls[1][0].where as Record<string, unknown>
    expect(sharedWhere).toMatchObject({ ivvySpaceId: { not: null }, venueId: { not: 'v1' } })
  })

  it('imports both rooms of a two-room booking as separate rows (#376)', async () => {
    prisma.area.findMany.mockResolvedValue([
      { id: 'a7', name: 'BALLROOM', ivvySpaceId: 7 },
      { id: 'a9', name: 'TERRACE', ivvySpaceId: 9 },
    ])
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(
      page([
        SESSION,
        {
          ...SESSION,
          id: 901,
          spaceId: 9,
          startTime: '19:00:00',
          endTime: '22:00:00',
          expectedAttendees: 60,
        },
      ]),
    )
    vi.mocked(client.getFunctionSpaceList).mockResolvedValue(
      page([
        { id: 7, name: 'Ballroom' },
        { id: 9, name: 'Terrace' },
      ]),
    )

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    expect(result.imported).toBe(2)
    expect(result.sessions).toBe(2)
    expect(result.duplicateSessions).toBe(0)
    const creates = prisma.calendarEvent.upsert.mock.calls.map((c) => c[0].create)
    expect(creates).toHaveLength(2)
    expect(creates[0]).toMatchObject({
      uid: 'ivvy-session-55-900',
      areaId: 'a7',
      location: 'Ballroom',
    })
    expect(creates[0].startsAt.toISOString()).toBe('2026-12-12T18:00:00.000Z')
    expect(creates[0].endsAt.toISOString()).toBe('2026-12-12T23:00:00.000Z')
    expect(creates[1]).toMatchObject({
      uid: 'ivvy-session-55-901',
      areaId: 'a9',
      location: 'Terrace',
      pax: 60,
    })
    expect(creates[1].startsAt.toISOString()).toBe('2026-12-12T19:00:00.000Z')
    expect(creates[1].endsAt.toISOString()).toBe('2026-12-12T22:00:00.000Z')

    // The sweep seen set still carries both session uids.
    const sessionSweep = prisma.calendarEvent.updateMany.mock.calls.find(
      (c) => c[0].where.uid.startsWith === 'ivvy-session-',
    )
    expect(sessionSweep?.[0].where.uid.notIn).toEqual(
      expect.arrayContaining(['ivvy-session-55-900', 'ivvy-session-55-901']),
    )
  })

  it('collapses exact duplicate sessions and keeps the dropped uid out of the seen set (#376)', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(
      page([
        { ...SESSION, id: 900 },
        { ...SESSION, id: 899 },
      ]),
    )

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    expect(result.imported).toBe(1)
    expect(result.sessions).toBe(1)
    expect(result.duplicateSessions).toBe(1)
    const creates = prisma.calendarEvent.upsert.mock.calls.map((c) => c[0].create)
    expect(creates).toHaveLength(1)
    expect(creates[0].uid).toBe('ivvy-session-55-899')

    // Only the kept uid is in the sweep's seen set — the dropped duplicate is
    // eligible to be soft-deleted by the clean-fetch sweep.
    const sessionSweep = prisma.calendarEvent.updateMany.mock.calls.find(
      (c) => c[0].where.uid.startsWith === 'ivvy-session-',
    )
    expect(sessionSweep?.[0].where.uid.notIn).toEqual(['ivvy-session-55-899'])
  })

  it('filters the sync reads by dateEventStart and startDate', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    await syncIvvyVenue('v1', { client, now: NOW })

    expect(client.getBookingList).toHaveBeenCalledWith(10, 0, {
      dateEventStart__GREATERTHAN: '2026-11-01 00:00:00',
      dateEventStart__LESSTHAN: '2027-12-01 23:59:59',
    })
    expect(client.getBookingSessionList).toHaveBeenCalledWith(10, 0, {
      startDate__GREATERTHAN: '2026-11-01 00:00:00',
      startDate__LESSTHAN: '2027-12-01 23:59:59',
    })
  })

  it('skips cancelled bookings and their sessions', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([{ ...BOOKING, currentStatus: 4 }]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.imported).toBe(0)
    expect(result.bookings).toBe(0)
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
    expect(client.getBookingBeoList).not.toHaveBeenCalled()
  })

  it('refuses a shared consumer with no own mapped rooms (#322 review)', async () => {
    prisma.venue.findFirst.mockResolvedValue({
      ...VENUE,
      id: 'v2',
      name: 'VENUE TWO',
      sharingEnabled: true,
      sharedIvvyVenueId: 'v1',
      sharedIvvyVenue: {
        id: 'v1',
        name: 'VENUE ONE',
        deletedAt: null,
        isActive: true,
        sharingEnabled: true,
        sharingScopes: null,
      },
    })
    prisma.area.findMany.mockResolvedValue([])
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))

    const result = await syncIvvyVenue('v2', { client, now: NOW })
    expect(result.ok).toBe(false)
    expect(result.errors[0]).toContain('NO MAPPED ROOMS')
    expect(client.getBookingList).not.toHaveBeenCalled()
  })

  it('imports everything and warns when no room is mapped', async () => {
    prisma.area.findMany.mockResolvedValue([])
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.roomsMapped).toBe(false)
    expect(result.warning).toContain('NO ROOMS MAPPED')
    expect(result.imported).toBe(1)
    expect(prisma.calendarEvent.upsert.mock.calls[0][0].create.areaId).toBeNull()
  })

  it('imports a combined room’s sessions onto the combination only', async () => {
    // The sync reads mapped areas only. A combination is an ordinary mapped
    // Area, and its components are unmapped, so the space's events land on the
    // combined room and never on a component.
    prisma.area.findMany.mockResolvedValue([
      { id: 'combined', name: 'RESTAURANT', ivvySpaceId: 7 },
    ])
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    expect(result.imported).toBe(1)
    const create = prisma.calendarEvent.upsert.mock.calls[0][0].create
    expect(create.areaId).toBe('combined')
    expect(create.uid).toBe('ivvy-session-55-900')
    // No component receives an imported row.
    expect(
      prisma.calendarEvent.upsert.mock.calls.every(
        (call) => call[0].create.areaId === 'combined',
      ),
    ).toBe(true)
    // The room query still only asks for mapped areas.
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ivvySpaceId: { not: null } }),
      }),
    )
  })

  it('never sweeps a dataset that failed to fetch', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockRejectedValue(new Error('502 SESSIONS'))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.errors.some((e) => e.includes('SESSIONS'))).toBe(true)
    const sweeps = prisma.calendarEvent.updateMany.mock.calls.map((c) => c[0].where.uid.startsWith)
    expect(sweeps).not.toContain('ivvy-session-')
    expect(sweeps).toContain('ivvy-blockout-')
  })

  it('never sweeps sessions when the booking read failed', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockRejectedValue(new Error('502 BOOKINGS'))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(false)
    expect(result.skippedSessions).toBe(1)
    expect(result.removed).toBe(0)
    expect(result.errors.some((e) => e.includes('BOOKINGS'))).toBe(true)
    expect(result.errors.some((e) => e.includes('SESSION SWEEP SKIPPED'))).toBe(true)
    const sweeps = prisma.calendarEvent.updateMany.mock.calls.map((c) => c[0].where.uid.startsWith)
    expect(sweeps).not.toContain('ivvy-session-')
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
    // The failure is persisted, not reported as a clean sync.
    const update = prisma.ivvyIntegration.update.mock.calls[0][0]
    expect(update.data.lastError).toContain('BOOKINGS')
    expect(update.data.lastSyncAt).toBeUndefined()
  })

  it('treats a 200 error body as a failed read, not an empty page', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'venue access denied' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as unknown as typeof fetch
    const client = createIvvyClient(INTEGRATION, fetchImpl)
    await expect(client.getBookingList(10, 0, {})).rejects.toThrow('venue access denied')
  })

  it('imports nothing when no booking status is selected', async () => {
    prisma.ivvyIntegration.findUnique.mockResolvedValue({ ...INTEGRATION, includeStatuses: [] })
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.bookings).toBe(0)
    expect(result.imported).toBe(0)
    expect(result.skippedSessions).toBe(0)
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
    // The explicit empty allow-list is a clean run: old session rows are swept.
    const sweeps = prisma.calendarEvent.updateMany.mock.calls.find(
      (c) => c[0].where.uid.startsWith === 'ivvy-session-',
    )
    expect(sweeps).toBeTruthy()
    expect(sweeps![0].where.uid.notIn).toBeUndefined()
  })

  it('imports blockouts at their real start and end times', async () => {
    const client = emptyClient()
    vi.mocked(client.getSpaceBlockoutList).mockResolvedValue(
      page([
        {
          id: 3,
          venueId: 10,
          spaceId: 7,
          name: 'Maintenance',
          startDate: '2026-12-20',
          startTime: '12:00:00',
          endDate: '2026-12-20',
          endTime: '13:00:00',
          bookedById: 1,
        },
        {
          id: 4,
          venueId: 10,
          spaceId: 7,
          name: 'Public Holiday',
          startDate: '2026-12-21',
          startTime: '00:00:00',
          endDate: '2026-12-21',
          endTime: '23:59:00',
          bookedById: 1,
        },
      ]),
    )
    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.blockouts).toBe(2)
    expect(result.duplicateSessions).toBe(0)

    const timed = prisma.calendarEvent.upsert.mock.calls[0][0].create
    expect(timed.uid).toBe('ivvy-blockout-3')
    expect(timed.title).toBe('BLOCKED — MAINTENANCE')
    expect(timed.startsAt.toISOString()).toBe('2026-12-20T12:00:00.000Z')
    expect(timed.endsAt.toISOString()).toBe('2026-12-20T13:00:00.000Z')
    expect(timed.allDay).toBe(false)

    const allDay = prisma.calendarEvent.upsert.mock.calls[1][0].create
    expect(allDay.uid).toBe('ivvy-blockout-4')
    expect(allDay.allDay).toBe(true)
    expect(allDay.startsAt.toISOString()).toBe('2026-12-21T00:00:00.000Z')
    expect(allDay.endsAt.toISOString()).toBe('2026-12-21T23:59:00.000Z')
  })
})

describe('ivvy server — room clash detection (#306)', () => {
  const BLOCKOUT = {
    id: 3,
    venueId: 10,
    spaceId: 7,
    name: 'Maintenance',
    startDate: '2026-12-20',
    startTime: '12:00:00',
    endDate: '2026-12-20',
    endTime: '13:00:00',
    bookedById: 1,
  }

  it('reconciles after the sweeps for the target venue with reliable kinds', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))
    scanRoomClashes.mockResolvedValue({ open: 2, created: 1, resolved: 1 })

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(scanRoomClashes).toHaveBeenCalledWith('v1', {
      reliableKinds: ['SESSION', 'BLOCKOUT'],
      now: NOW,
    })
    expect(result.roomClashes).toEqual({ open: 2, created: 1, resolved: 1 })
    expect(result.ok).toBe(true)
  })

  it('passes BLOCKOUT only when the session read failed', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockRejectedValue(new Error('502 SESSIONS'))
    vi.mocked(client.getSpaceBlockoutList).mockResolvedValue(page([BLOCKOUT]))

    await syncIvvyVenue('v1', { client, now: NOW })

    expect(scanRoomClashes).toHaveBeenCalledWith('v1', {
      reliableKinds: ['BLOCKOUT'],
      now: NOW,
    })
  })

  it('skips the scan when both iVvy lists are empty', async () => {
    const result = await syncIvvyVenue('v1', { client: emptyClient(), now: NOW })
    expect(scanRoomClashes).not.toHaveBeenCalled()
    expect(result.roomClashes).toEqual({ open: 0, created: 0, resolved: 0 })
  })

  it('never fails or delays a sync when clash detection throws', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))
    scanRoomClashes.mockRejectedValue(new Error('db down'))

    const result = await syncIvvyVenue('v1', { client, now: NOW })

    expect(result.ok).toBe(true)
    expect(result.errors.some((error) => error.includes('ROOM CLASHES'))).toBe(true)
    expect(result.roomClashes).toEqual({ open: 0, created: 0, resolved: 0 })
  })

  it('reports zeros for a failed sync', async () => {
    const result = await syncIvvyVenue('v1', {
      client: {
        ...emptyClient(),
        getBookingList: vi.fn(async () => {
          throw new Error('502 BOOKINGS')
        }),
      },
      now: NOW,
    })
    expect(result.roomClashes).toEqual({ open: 0, created: 0, resolved: 0 })
  })
})

describe('ivvy server — BEO cache', () => {
  // Documented booking-BEO payload (trimmed).
  const beoRaw = {
    id: 1114,
    venueId: 10,
    bookingId: 55,
    beoType: 3,
    beoNumber: 360,
    version: 1,
    versionNote: '',
    file: {
      url: 'https://signed.example/b.pdf',
      urlExpiry: '2026-12-01 00:05:00 UTC',
      filename: 'BEO-360.pdf',
    },
    templateName: 'Generic Venue Booking BEO',
    status: 4,
    createdBy: 1,
    createdDate: '2025-04-24 01:33:39 UTC',
  }

  it('downloads a new BEO immediately and stores it under the cache venue', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingBeoList).mockResolvedValue(page([beoRaw]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.beosDownloaded).toBe(1)
    // The list call carries the integration venue id, not the cache venue.
    expect(client.getBookingBeoList).toHaveBeenCalledWith(10, 55)
    expect(client.downloadBeo).toHaveBeenCalledWith('https://signed.example/b.pdf')
    const upsert = prisma.ivvyBeo.upsert.mock.calls[0][0]
    expect(upsert.where).toEqual({ venueId_ivvyBeoId: { venueId: 'v1', ivvyBeoId: 1114 } })
    expect(upsert.create).toMatchObject({
      venueId: 'v1',
      ivvyBookingId: 55,
      beoNumber: '360',
      beoType: 'BOOKING BEO',
      storagePath: join('ivvy', 'beo', 'v1', '55', '360.pdf'),
      ivvyVersion: '1',
    })
    expect(existsSync(join(uploadRoot, 'ivvy', 'beo', 'v1', '55', '360.pdf'))).toBe(true)
  })

  it('refreshes one booking BEO with the integration venue id', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingBeoList).mockResolvedValue(page([beoRaw]))

    const result = await refreshIvvyBeos('v1', 55, { client, now: NOW })
    expect(result).toMatchObject({ ok: true, downloaded: 1 })
    expect(client.getBookingBeoList).toHaveBeenCalledWith(10, 55)
  })

  it('skips a download when the version is unchanged and the file exists', async () => {
    const abs = storageDir('ivvy', 'beo', 'v1', '55', '360.pdf')
    mkdirSync(join(uploadRoot, 'ivvy', 'beo', 'v1', '55'), { recursive: true })
    writeFileSync(abs, '%PDF-1.4 cached')

    prisma.ivvyBeo.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      ivvyBookingId: 55,
      ivvyBeoId: 1114,
      beoNumber: '360',
      storagePath: join('ivvy', 'beo', 'v1', '55', '360.pdf'),
      ivvyVersion: '1',
      filename: '360.pdf',
      status: 4,
      beoType: 'BOOKING BEO',
      templateName: 'Generic Venue Booking BEO',
      downloadedAt: NOW,
    })

    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingBeoList).mockResolvedValue(page([beoRaw]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.beosSkipped).toBe(1)
    expect(result.beosDownloaded).toBe(0)
    expect(client.downloadBeo).not.toHaveBeenCalled()
    expect(prisma.ivvyBeo.update).toHaveBeenCalled()
    expect(prisma.ivvyBeo.upsert).not.toHaveBeenCalled()
  })

  it('keeps the cache when a BEO file is still pending', async () => {
    prisma.ivvyBeo.findFirst.mockResolvedValue({ id: 'b1', ivvyBeoId: 1114 })
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingBeoList).mockResolvedValue(page([{ ...beoRaw, file: null }]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.beosDownloaded).toBe(0)
    expect(client.downloadBeo).not.toHaveBeenCalled()
  })
})

describe('ivvy server — explicit BEO import', () => {
  it('creates one event per booking and never a BeoBlock', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        title: 'SMITH WEDDING',
        startsAt: new Date('2026-12-12T18:00:00Z'),
        endsAt: new Date('2026-12-12T23:00:00Z'),
        pax: 120,
        areaId: 'a7',
      },
    ])
    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 55, now: NOW })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.result).toMatchObject({ created: true, eventId: 'e-new', pdfAttached: false })
    const data = prisma.event.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      ivvyBookingId: 55,
      name: 'SMITH WEDDING',
      guestCount: 120,
      startTime: '18:00',
      endTime: '23:00',
      areaId: 'a7',
      status: 'DRAFT',
    })
    expect(data.eventDate.toISOString()).toBe('2026-12-12T00:00:00.000Z')
    expect(data.history[0].type).toBe('IVVY_IMPORT')
  })

  it('updates the same event on re-import (no duplicate)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        title: 'SMITH WEDDING',
        startsAt: new Date('2026-12-12T18:00:00Z'),
        endsAt: null,
        pax: 100,
        areaId: null,
      },
    ])
    prisma.event.findFirst.mockResolvedValue({
      id: 'e-old',
      history: [{ at: '2026-12-01T00:00:00.000Z', type: 'CREATED', note: 'EVENT CREATED' }],
    })
    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 55, now: NOW })
    expect(imported.ok).toBe(true)
    if (imported.ok) expect(imported.result).toMatchObject({ created: false, eventId: 'e-old' })
    expect(prisma.event.create).not.toHaveBeenCalled()
    const update = prisma.event.update.mock.calls[0][0]
    expect(update.where).toEqual({ id: 'e-old' })
    expect(update.data.history).toHaveLength(2)
    expect(update.data.history[1].type).toBe('IVVY_IMPORT')
  })

  it('refuses a booking that is not in this venue’s calendar', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([])
    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 999 })
    expect(imported.ok).toBe(false)
    if (!imported.ok) expect(imported.status).toBe(404)
    expect(prisma.event.create).not.toHaveBeenCalled()
  })

  it('recovers from the P2002 race instead of failing the import', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        title: 'SMITH WEDDING',
        startsAt: new Date('2026-12-12T18:00:00Z'),
        endsAt: null,
        pax: 120,
        areaId: null,
      },
    ])
    prisma.event.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'e-race', history: [] })
    prisma.event.create.mockRejectedValue({ code: 'P2002' })

    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 55, now: NOW })
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      expect(imported.result).toMatchObject({ created: false, eventId: 'e-race' })
    }
    expect(prisma.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'e-race' } }),
    )
  })

  it('imports a shared-in room booking from the owner cache into a receiver event (#456)', async () => {
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
      where.id === 'v2' ? { ...VENUE, id: 'v2', name: 'VENUE TWO' } : VENUE,
    )
    prisma.areaVenue.findMany.mockResolvedValue([{ area: { venueId: 'v2' } }])
    prisma.venue.findMany.mockResolvedValue([
      {
        id: 'v2',
        name: 'VENUE TWO',
        isActive: true,
        deletedAt: null,
        sharingEnabled: true,
        sharingScopes: null,
        sharedWooVenueId: null,
        sharedIvvyVenueId: null,
        sharedSwiftPosVenueId: null,
        sharedLocationVenueId: null,
      },
    ])
    prisma.calendarEvent.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          venueId: 'v2',
          uid: 'ivvy-session-55-900',
          title: 'SMITH WEDDING',
          description: null,
          startsAt: new Date('2026-12-12T18:00:00Z'),
          endsAt: new Date('2026-12-12T23:00:00Z'),
          pax: 120,
          areaId: 'a-shared',
          area: { name: 'SHARED ROOM' },
        },
      ])
    const storagePath = join('ivvy', 'beo', 'v2', '55', 'BEO-001.pdf')
    mkdirSync(join(uploadRoot, 'ivvy', 'beo', 'v2', '55'), { recursive: true })
    writeFileSync(join(uploadRoot, storagePath), '%PDF-1.4 cached')
    prisma.ivvyBeo.findFirst.mockResolvedValue({
      id: 'b2',
      filename: 'BEO-001.pdf',
      storagePath,
      deletedAt: null,
    })
    prisma.event.create.mockResolvedValue({ id: 'e-recv' })

    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 55, now: NOW })

    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.result).toMatchObject({
      created: true,
      eventId: 'e-recv',
      pdfAttached: true,
    })
    const data = prisma.event.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      ivvyBookingId: 55,
      name: 'SMITH WEDDING',
      areaId: 'a-shared',
      guestCount: 120,
    })
    // The cached BEO is read from the owner's cache venue, no iVvy call.
    expect(prisma.ivvyBeo.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', ivvyBookingId: 55, deletedAt: null },
      }),
    )
    const sharedWhere = prisma.calendarEvent.findMany.mock.calls[1][0].where as Record<string, unknown>
    expect(sharedWhere).toMatchObject({ venueId: { not: 'v1' } })
  })

  it('copies the cached BEO into the event attachment', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        title: 'SMITH WEDDING',
        startsAt: new Date('2026-12-12T18:00:00Z'),
        endsAt: new Date('2026-12-12T23:00:00Z'),
        pax: 120,
        areaId: 'a7',
      },
    ])
    const storagePath = join('ivvy', 'beo', 'v1', '55', 'BEO-001.pdf')
    mkdirSync(join(uploadRoot, 'ivvy', 'beo', 'v1', '55'), { recursive: true })
    writeFileSync(join(uploadRoot, storagePath), '%PDF-1.4 cached')
    prisma.ivvyBeo.findFirst.mockResolvedValue({
      id: 'b1',
      filename: 'BEO-001.pdf',
      storagePath,
      deletedAt: null,
    })
    prisma.event.create.mockResolvedValue({ id: 'e-pdf' })

    const imported = await importIvvyBookingToEvent({ venueId: 'v1', bookingId: 55, now: NOW })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.result).toMatchObject({ created: true, pdfAttached: true, eventId: 'e-pdf' })
    const data = prisma.event.create.mock.calls[0][0].data
    expect(data.pdfName).toBe('BEO-001.pdf')
    expect(data.pdfPath).toMatch(/^\/api\/upload\/[0-9a-f-]+-BEO-001\.pdf$/)
    const copied = join(uploadRoot, String(data.pdfPath).replace('/api/upload/', ''))
    expect(existsSync(copied)).toBe(true)
  })
})

describe('ivvy server — daily runner', () => {
  function bookingClient(): IvvyClient {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))
    return client
  }

  it('syncs each venue once per day and skips a same-day second run', async () => {
    let marker: Date | null = null
    prisma.ivvyIntegration.findMany.mockImplementation(async () => [
      { venueId: 'v1', lastSyncAt: marker },
    ])
    prisma.ivvyIntegration.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      if (data.lastSyncAt instanceof Date) marker = data.lastSyncAt
      return { ...INTEGRATION, lastSyncAt: marker }
    })

    const first = await runIvvySyncAll({ now: NOW, client: bookingClient() })
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ venueId: 'v1', skipped: false })
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledTimes(1)

    // A restart loses the in-process guard; the persisted marker must still
    // prevent a second paid sync on the same day.
    resetIvvyDailyAttempts()
    const second = await runIvvySyncAll({ now: NOW, client: bookingClient() })
    expect(second).toEqual([{ venueId: 'v1', skipped: true }])
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledTimes(1)
  })

  it('includes a shared consumer and writes each venue exactly once', async () => {
    let marker: Date | null = null
    prisma.ivvyIntegration.findMany.mockImplementation(async () => [
      { venueId: 'v1', lastSyncAt: marker },
    ])
    prisma.ivvyIntegration.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      if (data.lastSyncAt instanceof Date) marker = data.lastSyncAt
      return { ...INTEGRATION, lastSyncAt: marker }
    })
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'v2'
        ? {
            ...VENUE,
            id: 'v2',
            name: 'VENUE TWO',
            sharingEnabled: true,
            sharedIvvyVenueId: 'v1',
            sharedIvvyVenue: {
              id: 'v1',
              name: 'VENUE ONE',
              deletedAt: null,
              isActive: true,
              sharingEnabled: true,
              sharingScopes: null,
            },
          }
        : VENUE,
    )

    const first = await runIvvySyncAll({ now: NOW, client: bookingClient() })
    expect(first.map((r) => [r.venueId, r.skipped])).toEqual([
      ['v1', false],
      ['v2', false],
    ])
    const createdVenues = prisma.calendarEvent.upsert.mock.calls.map(
      (c) => c[0].create.venueId,
    )
    expect(createdVenues).toEqual(['v1', 'v2'])

    resetIvvyDailyAttempts()
    const second = await runIvvySyncAll({ now: NOW, client: bookingClient() })
    expect(second.every((r) => r.skipped)).toBe(true)
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledTimes(2)
  })

  it('honours ?force for a re-run', async () => {
    const first = await runIvvySyncAll({ now: NOW, client: bookingClient() })
    expect(first[0].skipped).toBe(false)
    const forced = await runIvvySyncAll({ now: NOW, force: true, client: bookingClient() })
    expect(forced[0].skipped).toBe(false)
    expect(prisma.calendarEvent.upsert).toHaveBeenCalledTimes(2)
  })
})

describe('ivvy server — BEO panel', () => {
  it('returns null when the booking is not in the venue calendar', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([])
    expect(await ivvyBookingPanel('v1', 55)).toBeNull()
  })

  it('derives the booking summary from the synced session', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        uid: 'ivvy-session-55-900',
        title: 'SMITH WEDDING',
        description:
          'BOOKING: ABC123\nSTATUS: CONFIRMED\nCONTACT: JANE SMITH\nPAX: 120\nBEO: BEO-001',
        startsAt: new Date('2026-12-12T18:00:00Z'),
        endsAt: new Date('2026-12-12T23:00:00Z'),
        pax: 120,
        area: { name: 'BALLROOM' },
      },
    ])
    prisma.ivvyBeo.findMany.mockResolvedValue([
      {
        id: 'b1',
        beoNumber: 'BEO-001',
        beoType: 'Banquet',
        templateName: null,
        status: 5,
        ivvyVersion: '2',
        filename: 'BEO-001.pdf',
        downloadedAt: NOW,
      },
    ])
    prisma.event.findFirst.mockResolvedValue({ id: 'e1' })
    const panel = await ivvyBookingPanel('v1', 55)
    expect(panel?.booking).toMatchObject({
      code: 'ABC123',
      status: 'CONFIRMED',
      pax: 120,
      areaName: 'BALLROOM',
      startTime: '18:00',
      endTime: '23:00',
    })
    expect(panel?.beos[0]).toMatchObject({ beoNumber: 'BEO-001', statusLabel: 'SENT' })
    expect(panel?.importedEventId).toBe('e1')
    expect(panel?.sharedRoom).toBe(false)
    // The BEO read is scoped to the cache venue (tightened #456).
    expect(prisma.ivvyBeo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', ivvyBookingId: 55, deletedAt: null },
      }),
    )
  })

  it('shows a shared-in room booking read-only from the owner cache with masked contact (#456)', async () => {
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
      where.id === 'v2' ? { ...VENUE, id: 'v2', name: 'VENUE TWO' } : VENUE,
    )
    prisma.calendarEvent.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          venueId: 'v2',
          uid: 'ivvy-session-55-900',
          title: 'SMITH WEDDING',
          description:
            'BOOKING: ABC123\nSTATUS: CONFIRMED\nCONTACT: JANE SMITH\nPAX: 120\nBEO: BEO-001',
          startsAt: new Date('2026-12-12T18:00:00Z'),
          endsAt: new Date('2026-12-12T23:00:00Z'),
          pax: 120,
          areaId: 'a-shared',
          area: { name: 'SHARED ROOM' },
        },
      ])
    prisma.ivvyBeo.findMany.mockResolvedValue([
      {
        id: 'b1',
        beoNumber: 'BEO-001',
        beoType: 'Banquet',
        templateName: null,
        status: 5,
        ivvyVersion: '1',
        filename: 'BEO-001.pdf',
        downloadedAt: NOW,
      },
    ])

    const panel = await ivvyBookingPanel('v1', 55)

    expect(panel?.sharedRoom).toBe(true)
    expect(panel?.booking).toMatchObject({
      code: 'ABC123',
      status: 'CONFIRMED',
      contact: 'RESERVED',
      pax: 120,
      areaName: 'SHARED ROOM',
    })
    expect(JSON.stringify(panel)).not.toContain('JANE')
    expect(panel?.beos).toHaveLength(1)
    // Reads the owner's cached BEOs — never inserts/calls iVvy.
    expect(prisma.ivvyBeo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', ivvyBookingId: 55, deletedAt: null },
      }),
    )
    expect(prisma.ivvyBeo.upsert).not.toHaveBeenCalled()
    const sharedWhere = prisma.calendarEvent.findMany.mock.calls[1][0].where as Record<string, unknown>
    expect(sharedWhere).toMatchObject({ venueId: { not: 'v1' }, source: 'IVVY', deletedAt: null })
    expect(sharedWhere.area).toMatchObject({ deletedAt: null })
  })

  it('lists every distinct room when the booking spans multiple rooms (#376)', async () => {
    const sessionRow = (uid: string, room: string, start: string, end: string) => ({
      uid,
      title: 'SMITH WEDDING',
      description: 'BOOKING: ABC123\nSTATUS: CONFIRMED',
      startsAt: new Date(start),
      endsAt: new Date(end),
      pax: 80,
      area: { name: room },
    })
    prisma.calendarEvent.findMany.mockResolvedValue([
      sessionRow('ivvy-session-55-900', 'BALLROOM', '2026-12-12T18:00:00Z', '2026-12-12T23:00:00Z'),
      sessionRow('ivvy-session-55-901', 'TERRACE', '2026-12-12T19:00:00Z', '2026-12-12T22:00:00Z'),
      sessionRow('ivvy-session-55-902', 'BALLROOM', '2026-12-12T20:00:00Z', '2026-12-12T21:00:00Z'),
    ])

    const panel = await ivvyBookingPanel('v1', 55)
    expect(panel?.booking.areaName).toBe('BALLROOM + TERRACE')
  })
})

describe('ivvy server — booking visibility scope', () => {
  it('treats a booking visible through a shared-in room as in the venue (#456)', async () => {
    prisma.calendarEvent.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    expect(await ivvyBookingInVenue('v1', 55)).toBe(true)
    const sharedWhere = prisma.calendarEvent.count.mock.calls[1][0].where as Record<string, unknown>
    expect(sharedWhere).toMatchObject({
      venueId: { not: 'v1' },
      source: 'IVVY',
      deletedAt: null,
    })
    expect(sharedWhere.area).toMatchObject({ deletedAt: null })
  })

  it('returns false for a booking in a foreign venue not shared with it', async () => {
    prisma.calendarEvent.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0)
    expect(await ivvyBookingInVenue('v1', 99)).toBe(false)
  })

  it('short-circuits when the venue owns the booking', async () => {
    prisma.calendarEvent.count.mockResolvedValueOnce(1)
    expect(await ivvyBookingInVenue('v1', 55)).toBe(true)
    expect(prisma.calendarEvent.count).toHaveBeenCalledTimes(1)
  })
})
