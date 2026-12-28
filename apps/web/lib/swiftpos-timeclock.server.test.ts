import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import { parseTimeClockReport, type SwiftPosClockStaffRef } from '@/lib/swiftpos-timeclock'

const mocks = vi.hoisted(() => ({
  fetchTimeClock: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  resolveClockPosition: vi.fn(),
  prisma: {
    timeClock: { create: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    venue: { findMany: vi.fn() },
    swiftPosIgnoredClerk: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/clock-position.server', () => ({
  resolveClockPosition: mocks.resolveClockPosition,
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchTimeClock: mocks.fetchTimeClock }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import {
  loadSwiftPosLiveStaffClocks,
  loadSwiftPosTimeClock,
  SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE,
} from '@/lib/swiftpos-timeclock.server'

const TZ = 'Pacific/Auckland'
const DAY = '2026-12-16'
// 2026-12-16T02:00Z = 15:00 NZDT
const NOW = new Date('2026-12-16T02:00:00.000Z')

const CONNECTION = {
  baseUrl: 'http://swift-secret-host:5080',
  authMode: 'NONE' as const,
  authToken: null,
}

const STAFF: SwiftPosClockStaffRef[] = [
  { id: 's1', firstName: 'JANE', lastName: 'DOE', swiftPosId: '17' },
  { id: 's2', firstName: 'JOHN', lastName: 'SMITH', swiftPosId: '18' },
]

const IDENTITY_OK = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const REPORT = parseTimeClockReport({
  sources: { touch: { state: 'live', note: null }, sales: { provider: 'sqlserver' } },
  live: [
    {
      id: 12,
      clockingGuid: 'GUID-LIVE',
      source: 'live',
      clerk: 17,
      clerkName: 'Jane Doe',
      clockOn: '2026-12-16 09:00:00',
      clockOff: null,
      breaks: [{ start: '2026-12-16 14:00:00', end: null }],
      location: 1,
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      payRate: 24.5,
    },
    { id: 13, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' },
  ],
  committed: [
    {
      id: 9002,
      clockingGuid: 'GUID-OPEN',
      clerk: 18,
      clerkName: 'John Smith',
      clockOn: '2026-12-16 09:30:00',
      clockOff: null,
      breaks: [{ start: '2026-12-16 10:00:00', end: '2026-12-16 10:15:00' }],
      role: 'FLOOR',
    },
    {
      id: 9001,
      clockingGuid: 'GUID-CLOSED',
      clerk: 17,
      clockOn: '2026-12-16 08:00:00',
      clockOff: '2026-12-16 12:00:00',
      breaks: [],
    },
  ],
  truncated: { live: true, committed: false },
})

function baseArgs(overrides: Record<string, unknown> = {}) {
  return {
    venueId: 'v1',
    connection: CONNECTION,
    fingerprint: 'fp-1',
    timezone: TZ,
    dayKey: DAY,
    staff: STAFF,
    now: NOW,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.resolveSwiftPosIdentity.mockResolvedValue(IDENTITY_OK)
  mocks.fetchTimeClock.mockResolvedValue(REPORT)
  mocks.resolveClockPosition.mockResolvedValue('pos-1')
  mocks.prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([])
  mocks.prisma.venue.findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadSwiftPosLiveStaffClocks — read-only live staff clocks (#419)', () => {
  it('maps matched live + open/closed committed clocks and never writes TimeClock or resolves positions', async () => {
    const result = await loadSwiftPosLiveStaffClocks(baseArgs())

    expect(mocks.fetchTimeClock).toHaveBeenCalledWith(CONNECTION, DAY, '2026-12-17')
    expect(mocks.resolveClockPosition).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.update).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: { in: ['v1'] },
          swiftPosClockId: { in: ['guid-closed'] },
        },
        select: { swiftPosClockId: true },
      }),
    )

    expect(result.clocks).toHaveLength(3)
    expect(result.clocks[0]).toMatchObject({
      key: 'guid-live',
      staffId: 's1',
      source: 'LIVE',
      clockIn: '2026-12-15T20:00:00.000Z',
      breaksMinutes: 0,
      breakState: 'ON_BREAK',
      breakSinceLocal: '14:00',
      role: 'BARISTA',
      locationName: 'MAIN BAR',
      payRate: 24.5,
    })
    expect(result.clocks[1]).toMatchObject({
      key: 'guid-open',
      staffId: 's2',
      source: 'COMMITTED',
      clockIn: '2026-12-15T20:30:00.000Z',
      breaksMinutes: 15,
      breakState: 'WORKING',
      breakSinceLocal: null,
      role: 'FLOOR',
      locationName: null,
      payRate: null,
    })
    expect(result.clocks[2]).toMatchObject({
      key: 'guid-closed',
      staffId: 's1',
      source: 'COMMITTED',
      clockIn: new Date('2026-12-15T19:00:00.000Z'),
      clockOut: new Date('2026-12-15T23:00:00.000Z'),
      breaksMinutes: 0,
      role: null,
      location: null,
      locationName: null,
      payRate: null,
    })
    expect(result.timeClock).toMatchObject({
      status: 'OK',
      touchState: 'live',
      touchNote: null,
      liveCount: 1,
      committedOpenCount: 1,
      committedClosedCount: 1,
      finishedCount: 0,
      matchedCount: 3,
      truncatedLive: true,
    })
    expect(result.timeClock.unmatchedClerks).toEqual([
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
    ])
    const serialised = JSON.stringify(result)
    expect(serialised).not.toContain('swift-secret-host')
    expect(serialised).not.toContain('http://')
  })

  it('drops ignored clerk codes from unmatchedClerks after the cached vendor read (#444)', async () => {
    mocks.prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([{ clerkId: '55' }])
    const result = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(result.timeClock.unmatchedClerks).toEqual([])
    expect(mocks.prisma.swiftPosIgnoredClerk.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
  })

  it('marks a snapshot source row as SNAPSHOT and surfaces touch state + note', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'snapshot', note: 'live unavailable' } },
        live: [
          {
            id: 21,
            clockingGuid: null,
            source: 'snapshot',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const result = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(result.clocks).toHaveLength(1)
    expect(result.clocks[0]).toMatchObject({ source: 'SNAPSHOT', key: '21' })
    expect(result.timeClock).toMatchObject({
      status: 'OK',
      touchState: 'snapshot',
      touchNote: 'live unavailable',
    })
  })

  it('surfaces unavailable touch state with no clocks but still matches committed rows', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'unavailable', note: 'touch db offline' } },
        committed: [
          {
            id: 9002,
            clockingGuid: 'GUID-OPEN',
            clerk: 18,
            clockOn: '2026-12-16 09:30:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )
    const result = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(result.clocks).toHaveLength(1)
    expect(result.clocks[0]).toMatchObject({ source: 'COMMITTED', staffId: 's2' })
    expect(result.timeClock).toMatchObject({
      status: 'OK',
      touchState: 'unavailable',
      touchNote: 'touch db offline',
      liveCount: 0,
      committedOpenCount: 1,
      matchedCount: 1,
    })
  })

  it('shares the 15 s vendor cache between reads and bypasses it with force', async () => {
    vi.useFakeTimers()
    try {
      const first = await loadSwiftPosLiveStaffClocks(baseArgs())
      expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(5_000)
      const second = await loadSwiftPosLiveStaffClocks(baseArgs())
      expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)
      expect(second.timeClock.fetchedAt).toBe(first.timeClock.fetchedAt)

      const forced = await loadSwiftPosLiveStaffClocks(baseArgs({ force: true }))
      expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(2)
      expect(forced.timeClock.fetchedAt).not.toBe(first.timeClock.fetchedAt)

      vi.advanceTimersByTime(16_000)
      await loadSwiftPosLiveStaffClocks(baseArgs())
      expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('maps not connected / identity / auth / 404 / outage failures without throwing or leaking secrets', async () => {
    const notConnected = await loadSwiftPosLiveStaffClocks(baseArgs({ connection: null }))
    expect(notConnected.timeClock).toMatchObject({ status: 'NOT_CONNECTED' })
    expect(notConnected.clocks).toEqual([])
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()

    mocks.resolveSwiftPosIdentity.mockResolvedValueOnce({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    const identity = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(identity.timeClock).toMatchObject({
      status: 'IDENTITY_BLOCKED',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(0)

    mocks.resolveSwiftPosIdentity.mockResolvedValueOnce({
      status: 'AUTH_REQUIRED',
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'token',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
      canProceed: false,
    })
    const identityAuth = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(identityAuth.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      message: 'AUTH REQUIRED — TOKEN NOT CONFIGURED',
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const missing = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(missing.timeClock).toMatchObject({
      status: 'NOT_AVAILABLE',
      message: `${SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE} — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)`,
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const auth = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(auth.timeClock).toMatchObject({
      status: 'AUTH_FAILED',
      vendorCode: 'AUTH_INVALID',
      message: 'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
    })
    expect(JSON.stringify(auth.timeClock)).not.toContain('Unauthorized')

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED http://swift-secret-host:5080'),
    )
    const outage = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(outage.timeClock).toMatchObject({
      status: 'UNAVAILABLE',
      message: 'COULD NOT REACH SWIFTDOSNET',
    })
    expect(JSON.stringify(outage.timeClock)).not.toContain('swift-secret-host')
    expect(JSON.stringify(outage.timeClock)).not.toContain('ECONNREFUSED')
  })

  it('surfaces SCOPE_DENIED distinctly from a rejected token without leaking host or token (#427)', async () => {
    const connection = {
      baseUrl: 'http://swift-secret-host:5080',
      authMode: 'TOKEN' as const,
      authToken: 'sdos_TimeClockSecretToken',
    }
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const scoped = await loadSwiftPosLiveStaffClocks(baseArgs({ connection }))
    expect(scoped.clocks).toEqual([])
    expect(scoped.timeClock).toEqual({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
      message:
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    })
    const serialised = JSON.stringify(scoped)
    expect(serialised).not.toContain('swift-secret-host')
    expect(serialised).not.toContain('sdos_TimeClockSecretToken')
    expect(serialised).not.toContain('Forbidden')
  })

  it('names the vendor build on 404 and SCOPE_DENIED copy without leaking token or host (#435)', async () => {
    const connection = {
      baseUrl: 'http://swift-secret-host:5080',
      authMode: 'TOKEN' as const,
      authToken: 'sdos_TimeClockSecretToken',
    }
    mocks.resolveSwiftPosIdentity.mockResolvedValue({ ...IDENTITY_OK, build: 'V2.2.1' })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const missing = await loadSwiftPosLiveStaffClocks(baseArgs({ connection }))
    expect(missing.timeClock).toEqual({
      status: 'NOT_AVAILABLE',
      message: `${SWIFTPOS_TIMECLOCK_NOT_AVAILABLE_MESSAGE} — BUILD V2.2.1`,
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const scoped = await loadSwiftPosLiveStaffClocks(baseArgs({ connection }))
    expect(scoped.timeClock).toEqual({
      status: 'AUTH_FAILED',
      vendorCode: 'SCOPE_DENIED',
      message:
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
    })
    const serialised = JSON.stringify(scoped)
    expect(serialised).not.toContain('swift-secret-host')
    expect(serialised).not.toContain('sdos_TimeClockSecretToken')
  })

  it('maps an auth failure with no vendor code to the generic token message (#427)', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', null),
    )
    const auth = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(auth.timeClock).toEqual({
      status: 'AUTH_FAILED',
      vendorCode: null,
      message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    })
  })

  it('does not cache a vendor failure', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(failed.timeClock.status).toBe('UNAVAILABLE')

    mocks.fetchTimeClock.mockResolvedValueOnce(REPORT)
    const retried = await loadSwiftPosLiveStaffClocks(baseArgs())
    expect(retried.timeClock.status).toBe('OK')
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(2)
  })

  it('filters live/open-committed clocks to the venue-owned locations in a shared family (#483)', async () => {
    const VENUE_A = {
      id: 'venue-a',
      name: 'EATERY',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosLocationIds: ['1'],
      swiftPosLastCheck: null,
    }
    const VENUE_B = {
      id: 'venue-b',
      name: 'EVENTS UPSTAIRS',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'venue-a',
      swiftPosLocationIds: ['2'],
      swiftPosLastCheck: null,
    }
    mocks.prisma.venue.findMany.mockImplementation(async (args: { where?: Record<string, unknown>; take?: number }) => {
      if (args?.take === 1 && args?.where?.id === 'venue-a') return [VENUE_A]
      if (args?.where?.OR) return [VENUE_A, VENUE_B]
      return []
    })
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        live: [
          { id: 1, clockingGuid: 'GUID-LIVE-1', clerk: 17, clockOn: '2026-12-16 09:00:00', location: 1 },
          { id: 2, clockingGuid: 'GUID-LIVE-2', clerk: 18, clockOn: '2026-12-16 09:00:00', location: 2 },
          { id: 3, clerk: 55, clerkName: 'OTHER DEPT', clockOn: '2026-12-16 09:00:00', location: 2 },
        ],
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-OPEN-1',
            clerk: 17,
            clockOn: '2026-12-16 09:00:00',
            clockOff: null,
            location: 1,
          },
        ],
      }),
    )
    const result = await loadSwiftPosLiveStaffClocks(baseArgs({ venueId: 'venue-a' }))
    expect(result.clocks).toHaveLength(2)
    expect(result.clocks.map((row) => row.key)).toEqual(['guid-live-1', 'guid-open-1'])
    expect(result.timeClock.unmatchedClerks).toEqual([])
    expect(result.timeClock.outOfLocationCount).toBe(2)
    expect(result.timeClock.unmappedLocationCount).toBe(0)
  })

  it('maps finished Touch + closed committed clocks and suppresses keys present in a local TimeClock (own or shared-family venue) (#627)', async () => {
    const VENUE_A = {
      id: 'venue-a',
      name: 'EATERY',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosLocationIds: ['1'],
      swiftPosLastCheck: null,
    }
    const VENUE_B = {
      id: 'venue-b',
      name: 'EVENTS UPSTAIRS',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'venue-a',
      swiftPosLocationIds: ['2'],
      swiftPosLastCheck: null,
    }
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'venue-a') return [VENUE_A]
        if (args?.where?.OR) return [VENUE_A, VENUE_B]
        return []
      },
    )
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      { swiftPosClockId: 'guid-closed-local' },
      { swiftPosClockId: 'guid-fin-local' },
    ])
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        committed: [
          {
            id: 1,
            clockingGuid: 'GUID-CLOSED-LOCAL',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 12:00:00',
            location: 1,
            role: 'BARISTA',
            payRate: 26,
          },
          {
            id: 2,
            clockingGuid: 'GUID-CLOSED-KEEP',
            clerk: 17,
            clockOn: '2026-12-16 08:30:00',
            clockOff: '2026-12-16 12:30:00',
            location: 1,
            role: 'BARISTA',
            payRate: 26,
          },
        ],
        finished: [
          {
            id: 50,
            clockingGuid: 'GUID-FIN-LOCAL',
            clerk: 18,
            clockOn: '2026-12-16 09:00:00',
            clockOff: '2026-12-16 11:00:00',
            location: 1,
            locationName: 'MAIN BAR',
            role: 'FLOOR',
            payRate: 22,
          },
          {
            id: 51,
            clockingGuid: 'GUID-FIN-KEEP',
            source: 'snapshot',
            clerk: 18,
            clockOn: '2026-12-16 12:00:00',
            clockOff: '2026-12-16 13:00:00',
            location: 1,
            locationName: 'MAIN BAR',
            role: 'FLOOR',
            payRate: 22,
          },
          {
            id: 52,
            clockingGuid: null,
            clerk: 18,
            clockOn: '2026-12-16 13:00:00',
            clockOff: '2026-12-16 14:00:00',
            location: 1,
          },
        ],
      }),
    )

    const result = await loadSwiftPosLiveStaffClocks(
      baseArgs({ venueId: 'venue-a' }),
    )

    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: { in: ['venue-a', 'venue-b'] },
          swiftPosClockId: {
            in: ['guid-closed-local', 'guid-closed-keep', 'guid-fin-keep', 'guid-fin-local'],
          },
        },
      }),
    )
    expect(result.clocks.map((row) => row.key).sort()).toEqual([
      '18:2026-12-16T00:00:00.000Z',
      'guid-closed-keep',
      'guid-fin-keep',
    ])
    const closedKeep = result.clocks.find((row) => row.key === 'guid-closed-keep')
    expect(closedKeep).toMatchObject({
      source: 'COMMITTED',
      staffId: 's1',
      clockIn: new Date('2026-12-15T19:30:00.000Z'),
      clockOut: new Date('2026-12-15T23:30:00.000Z'),
      role: 'BARISTA',
      payRate: 26,
    })
    const finKeep = result.clocks.find((row) => row.key === 'guid-fin-keep')
    expect(finKeep).toMatchObject({
      source: 'SNAPSHOT',
      staffId: 's2',
      clockIn: '2026-12-15T23:00:00.000Z',
      clockOut: '2026-12-16T00:00:00.000Z',
      awaitingCommit: true,
      locationName: 'MAIN BAR',
      role: 'FLOOR',
      payRate: 22,
    })
    const noGuid = result.clocks.find((row) => row.key === '18:2026-12-16T00:00:00.000Z')
    expect(noGuid).toMatchObject({
      source: 'LIVE',
      staffId: 's2',
      awaitingCommit: true,
      location: '1',
      clockOut: '2026-12-16T01:00:00.000Z',
    })
    expect(result.timeClock).toMatchObject({
      status: 'OK',
      committedClosedCount: 1,
      finishedCount: 2,
      matchedCount: 3,
    })
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.update).not.toHaveBeenCalled()
    expect(mocks.resolveClockPosition).not.toHaveBeenCalled()
  })

  it('suppresses closed vendor rows whose key matches a soft-deleted local TimeClock (#627)', async () => {
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      { swiftPosClockId: 'guid-deleted', deletedAt: new Date('2026-12-16T03:00:00.000Z') },
      { swiftPosClockId: 'guid-fin-deleted', deletedAt: new Date('2026-12-16T03:00:00.000Z') },
    ])
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        committed: [
          {
            id: 1,
            clockingGuid: 'GUID-DELETED',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 12:00:00',
            breaks: [],
          },
        ],
        finished: [
          {
            id: 50,
            clockingGuid: 'GUID-FIN-DELETED',
            clerk: 18,
            clockOn: '2026-12-16 09:00:00',
            clockOff: '2026-12-16 11:00:00',
            breaks: [],
          },
        ],
      }),
    )

    const result = await loadSwiftPosLiveStaffClocks(baseArgs())

    expect(result.clocks).toEqual([])
    expect(result.timeClock).toMatchObject({
      status: 'OK',
      committedClosedCount: 0,
      finishedCount: 0,
      matchedCount: 0,
    })
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: { in: ['v1'] },
          swiftPosClockId: { in: ['guid-deleted', 'guid-fin-deleted'] },
        },
        select: { swiftPosClockId: true },
      }),
    )
  })
})

describe('loadSwiftPosTimeClock — shared-family location import (#483)', () => {
  const VENUE_A = {
    id: 'venue-a',
    name: 'EATERY',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosLocationIds: ['1'],
    swiftPosLastCheck: null,
  }
  const VENUE_B = {
    id: 'venue-b',
    name: 'EVENTS UPSTAIRS',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: 'venue-a',
    swiftPosLocationIds: ['2'],
    swiftPosLastCheck: null,
  }

  function mockFamily(consumerId: string) {
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === consumerId) {
          return [consumerId === 'venue-a' ? VENUE_A : { ...VENUE_B, sharedSwiftPosVenueId: 'venue-a' }]
        }
        if (args?.where?.OR) return [VENUE_A, VENUE_B]
        return [] // staff share source venues
      },
    )
  }

  const REPORT = parseTimeClockReport({
    sources: { touch: { state: 'live' } },
    live: [
      { id: 1, clerk: 17, clockOn: '2026-12-16 09:00:00', location: 1, locationName: 'MAIN BAR' },
      { id: 2, clerk: 18, clockOn: '2026-12-16 09:00:00', location: 2, locationName: 'UPSTAIRS' },
      { id: 3, clerk: 55, clerkName: 'UNMAPPED CLERK', clockOn: '2026-12-16 09:00:00', location: 9 },
    ],
    committed: [
      {
        id: 9001,
        clockingGuid: 'GUID-A-1',
        clerk: 17,
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 16:00:00',
        location: 1,
        locationName: 'MAIN BAR',
      },
      {
        id: 9002,
        clockingGuid: 'GUID-ELSE',
        clerk: 18,
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 16:00:00',
        location: 1,
      },
      {
        id: 9003,
        clockingGuid: 'GUID-B-1',
        clerk: 18,
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 16:00:00',
        location: 2,
        locationName: 'UPSTAIRS',
      },
    ],
    finished: [
      {
        id: 50,
        clockingGuid: 'GUID-FIN-OWN',
        clerk: 18,
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 10:00:00',
        location: 1,
      },
      {
        id: 51,
        clockingGuid: 'GUID-FIN-ELSE',
        clerk: 18,
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 10:00:00',
        location: 1,
      },
    ],
  })

  it('venue A imports only location-1 rows, stamps the location and reports cross-venue keys', async () => {
    mockFamily('venue-a')
    mocks.fetchTimeClock.mockResolvedValue(REPORT)
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      {
        id: 'tc-else',
        venueId: 'venue-b',
        swiftPosClockId: 'guid-else',
        approvalStatus: 'PENDING',
        deletedAt: null,
        clockOut: new Date('2026-12-16T04:00:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
      },
      {
        id: 'tc-fin-else',
        venueId: 'venue-b',
        swiftPosClockId: 'guid-fin-else',
        approvalStatus: 'APPROVED',
        deletedAt: null,
        clockOut: new Date('2026-12-16T04:00:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
      },
    ])

    const result = await loadSwiftPosTimeClock({
      venueId: 'venue-a',
      connection: CONNECTION,
      fingerprint: 'fp-1',
      from: DAY,
      to: DAY,
      timezone: TZ,
      now: NOW,
    })

    expect(result.locationScope.mode).toBe('SHARED')
    expect(result.locationScope.configured).toEqual(['1'])
    expect(result.locationScope.warnings).toEqual([])
    expect(result.live.map((row) => row.id)).toEqual(['1'])
    expect(result.unmatchedClerks).toEqual([])
    expect(result.outOfLocation.count).toBe(2)
    expect(result.outOfLocation.groups[0]).toMatchObject({
      location: '2',
      locationName: 'UPSTAIRS',
      verdict: 'OTHER',
      venueId: 'venue-b',
      venueName: 'EVENTS UPSTAIRS',
    })
    expect(result.unmappedLocation.count).toBe(1)
    expect(result.unmappedLocation.groups[0]).toMatchObject({
      location: '9',
      verdict: 'UNMAPPED',
    })
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: { in: ['venue-a', 'venue-b'] },
          swiftPosClockId: { in: ['guid-a-1', 'guid-else', 'guid-fin-own', 'guid-fin-else'] },
        },
      }),
    )
    // Only the owned location-1 key not already present elsewhere is created,
    // at the destination venue, with its role resolved in that venue.
    expect(mocks.resolveClockPosition).toHaveBeenCalledWith(
      's1',
      'venue-a',
      new Date('2026-12-15T19:00:00.000Z'),
    )
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        staffId: 's1',
        venueId: 'venue-a',
        swiftPosClockId: 'guid-a-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    })
    expect(result.importSummary.created).toBe(1)
    expect(result.importSummary.importedElsewhere).toEqual({
      count: 1,
      rows: [
        expect.objectContaining({
          swiftPosClockId: 'guid-else',
          venueId: 'venue-b',
          venueName: 'EVENTS UPSTAIRS',
          staffName: 'JOHN SMITH',
        }),
      ],
    })
    // Finished row whose GUID already lives at venue B is suppressed.
    expect(result.finished.map((row) => row.id)).toEqual(['50'])
  })

  it('venue B (receiver) imports only its location-2 rows with the destination venue role', async () => {
    mockFamily('venue-b')
    mocks.fetchTimeClock.mockResolvedValue(REPORT)
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
    mocks.prisma.timeClock.findMany.mockResolvedValue([])

    const result = await loadSwiftPosTimeClock({
      venueId: 'venue-b',
      connection: CONNECTION,
      fingerprint: 'fp-1',
      from: DAY,
      to: DAY,
      timezone: TZ,
      now: NOW,
    })

    expect(result.locationScope.mode).toBe('SHARED')
    expect(result.locationScope.configured).toEqual(['2'])
    expect(result.live.map((row) => row.id)).toEqual(['2'])
    expect(result.outOfLocation.count).toBe(5)
    expect(result.outOfLocation.groups[0]).toMatchObject({
      location: '1',
      locationName: 'MAIN BAR',
      verdict: 'OTHER',
      venueId: 'venue-a',
      venueName: 'EATERY',
    })
    // Shared staff (same clerk code) imports once at venue B with venue B's role.
    expect(mocks.resolveClockPosition).toHaveBeenCalledWith(
      's2',
      'venue-b',
      new Date('2026-12-15T19:00:00.000Z'),
    )
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        staffId: 's2',
        venueId: 'venue-b',
        swiftPosClockId: 'guid-b-1',
        swiftPosLocationId: '2',
        swiftPosLocationName: 'UPSTAIRS',
      }),
    })
    expect(result.importSummary.importedElsewhere).toEqual({ count: 0, rows: [] })
  })

  it('warns and claims nothing when the venue has empty locations in a shared family (#483)', async () => {
    const emptyA = { ...VENUE_A, swiftPosLocationIds: [] }
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'venue-a') return [emptyA]
        if (args?.where?.OR) return [emptyA, VENUE_B]
        return []
      },
    )
    mocks.fetchTimeClock.mockResolvedValue(REPORT)
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
    const result = await loadSwiftPosTimeClock({
      venueId: 'venue-a',
      connection: CONNECTION,
      fingerprint: 'fp-1',
      from: DAY,
      to: DAY,
      timezone: TZ,
      now: NOW,
    })
    expect(result.locationScope.mode).toBe('SHARED')
    expect(result.locationScope.configured).toEqual([])
    expect(result.locationScope.warnings).toEqual([
      'NO SWIFT POS LOCATIONS CONFIGURED FOR THIS VENUE — SET IN SETTINGS → SWIFT POS → SALES',
    ])
    expect(result.live).toEqual([])
    expect(result.importSummary.created).toBe(0)
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
  })
})
