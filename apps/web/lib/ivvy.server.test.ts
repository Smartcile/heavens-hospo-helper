import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
    ivvyIntegration: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    area: { findMany: vi.fn() },
    calendarEvent: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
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
}))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))

import {
  importIvvyBookingToEvent,
  ivvyBookingPanel,
  ivvyConfigView,
  ivvyVenueContext,
  syncIvvyVenue,
  testIvvyConnection,
  type IvvyClient,
} from './ivvy.server'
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

const BOOKING = {
  id: 55,
  code: 'ABC123',
  name: 'Smith Wedding',
  status: 3,
  dateEventStart: '2026-12-12',
  contactName: 'Jane Smith',
  contactEmail: 'jane@example.com',
  contactPhone: '021 123 4567',
  guestNumber: 120,
}

const SESSION = {
  id: 900,
  bookingId: 55,
  spaceId: 7,
  dateStart: '2026-12-12T18:00:00',
  dateEnd: '2026-12-12T23:00:00',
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
  uploadRoot = mkdtempSync(join(tmpdir(), 'ivvy-test-'))
  process.env.UPLOAD_PATH = uploadRoot

  prisma.venue.findFirst.mockResolvedValue(VENUE)
  prisma.ivvyIntegration.findUnique.mockResolvedValue(INTEGRATION)
  prisma.ivvyIntegration.update.mockResolvedValue(INTEGRATION)
  prisma.area.findMany.mockResolvedValue([{ id: 'a7', name: 'BALLROOM', ivvySpaceId: 7 }])
  prisma.calendarEvent.upsert.mockResolvedValue({ id: 'ce1' })
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 0 })
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.calendarEvent.count.mockResolvedValue(0)
  prisma.ivvyBeo.findMany.mockResolvedValue([])
  prisma.ivvyBeo.findFirst.mockResolvedValue(null)
  prisma.ivvyBeo.upsert.mockResolvedValue({ id: 'b1' })
  prisma.ivvyBeo.update.mockResolvedValue({ id: 'b1' })
  prisma.ivvyBeo.updateMany.mockResolvedValue({ count: 0 })
  prisma.event.findFirst.mockResolvedValue(null)
  prisma.event.create.mockResolvedValue({ id: 'e-new' })
  prisma.event.update.mockResolvedValue({ id: 'e-old' })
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
      sharedIvvyVenue: { id: 'v2', name: 'VENUE TWO', deletedAt: null },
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
      sharedIvvyVenue: { id: 'v1', name: 'VENUE ONE', deletedAt: null },
    })
    const context = await ivvyVenueContext('v2')
    expect(context.ok).toBe(true)
    if (context.ok) {
      expect(context.context.sourceVenueId).toBe('v1')
      expect(context.context.shared).toBe(true)
    }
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

  it('skips cancelled bookings and their sessions', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([{ ...BOOKING, status: 4 }]))
    vi.mocked(client.getBookingSessionList).mockResolvedValue(page([SESSION]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.imported).toBe(0)
    expect(result.bookings).toBe(0)
    expect(prisma.calendarEvent.upsert).not.toHaveBeenCalled()
    expect(client.getBookingBeoList).not.toHaveBeenCalled()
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

  it('maps a whole-day blockout to an all-day BLOCKED event', async () => {
    const client = emptyClient()
    vi.mocked(client.getSpaceBlockoutList).mockResolvedValue(
      page([
        {
          id: 3,
          spaceId: 7,
          name: 'Maintenance',
          description: 'Carpet clean',
          dateStart: '2026-12-20T00:00:00',
          dateEnd: '2026-12-20T23:59:00',
        },
      ]),
    )
    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.blockouts).toBe(1)
    const create = prisma.calendarEvent.upsert.mock.calls[0][0].create
    expect(create.uid).toBe('ivvy-blockout-3')
    expect(create.title).toBe('BLOCKED — MAINTENANCE')
    expect(create.allDay).toBe(true)
  })
})

describe('ivvy server — BEO cache', () => {
  const beoRaw = {
    id: 11,
    bookingId: 55,
    beoNumber: 'BEO-001',
    status: 5,
    version: 2,
    file: { url: 'https://signed.example/b.pdf', name: 'BEO-001.pdf' },
  }

  it('downloads a new BEO immediately and stores it under the cache venue', async () => {
    const client = emptyClient()
    vi.mocked(client.getBookingList).mockResolvedValue(page([BOOKING]))
    vi.mocked(client.getBookingBeoList).mockResolvedValue(page([beoRaw]))

    const result = await syncIvvyVenue('v1', { client, now: NOW })
    expect(result.beosDownloaded).toBe(1)
    expect(client.downloadBeo).toHaveBeenCalledWith('https://signed.example/b.pdf')
    const upsert = prisma.ivvyBeo.upsert.mock.calls[0][0]
    expect(upsert.where).toEqual({ venueId_ivvyBeoId: { venueId: 'v1', ivvyBeoId: 11 } })
    expect(upsert.create).toMatchObject({
      venueId: 'v1',
      ivvyBookingId: 55,
      beoNumber: 'BEO-001',
      storagePath: join('ivvy', 'beo', 'v1', '55', 'BEO-001.pdf'),
      ivvyVersion: '2',
    })
    expect(existsSync(join(uploadRoot, 'ivvy', 'beo', 'v1', '55', 'BEO-001.pdf'))).toBe(true)
  })

  it('skips a download when the version is unchanged and the file exists', async () => {
    const abs = storageDir('ivvy', 'beo', 'v1', '55', 'BEO-001.pdf')
    mkdirSync(join(uploadRoot, 'ivvy', 'beo', 'v1', '55'), { recursive: true })
    writeFileSync(abs, '%PDF-1.4 cached')

    prisma.ivvyBeo.findFirst.mockResolvedValue({
      id: 'b1',
      venueId: 'v1',
      ivvyBookingId: 55,
      ivvyBeoId: 11,
      beoNumber: 'BEO-001',
      storagePath: join('ivvy', 'beo', 'v1', '55', 'BEO-001.pdf'),
      ivvyVersion: '2',
      filename: 'BEO-001.pdf',
      status: 5,
      beoType: null,
      templateName: null,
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
    prisma.ivvyBeo.findFirst.mockResolvedValue({ id: 'b1', ivvyBeoId: 11 })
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
  })
})
