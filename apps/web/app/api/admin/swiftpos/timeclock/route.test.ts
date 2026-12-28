import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  fetchTimeClock: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  resolveClockPosition: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    timeClock: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    swiftPosIgnoredClerk: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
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

import { GET } from './route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'
import { parseTimeClockReport } from '@/lib/swiftpos-timeclock'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(path: string, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
  } as unknown as NextRequest
}

const venue = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `VENUE ${id}`,
  swiftPosBaseUrl: `http://swift-${id.toLowerCase()}:5080`,
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  timezone: 'Pacific/Auckland',
  ...overrides,
})

const STAFF = [
  { id: 's1', firstName: 'JANE', lastName: 'DOE', swiftPosId: '17' },
  { id: 's2', firstName: 'JOHN', lastName: 'SMITH', swiftPosId: '18' },
  { id: 's3', firstName: 'DUP', lastName: 'ONE', swiftPosId: '99' },
  { id: 's4', firstName: 'DUP', lastName: 'TWO', swiftPosId: '99' },
]

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const EMPTY_REPORT = parseTimeClockReport({
  sources: { touch: { state: 'live', note: null } },
  live: [],
  committed: [],
})

const URL_BASE = '/api/admin/swiftpos/timeclock?venueId=A&from=2026-12-16&to=2026-12-16'

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.resolveClockPosition.mockResolvedValue('pos-1')
  mocks.fetchTimeClock.mockResolvedValue(EMPTY_REPORT)
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
  mocks.prisma.venue.findMany.mockResolvedValue([])
  mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
  mocks.prisma.timeClock.findMany.mockResolvedValue([])
  mocks.prisma.swiftPosIgnoredClerk.findMany.mockResolvedValue([])
  mocks.prisma.timeClock.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'tc-new', ...data }),
  )
  mocks.prisma.timeClock.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: where.id,
      ...data,
    }),
  )
  mocks.prisma.$transaction.mockImplementation((ops: unknown[]) => Promise.all(ops))
})

describe('GET /api/admin/swiftpos/timeclock guards + venue scope', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request(URL_BASE))).status).toBe(401)
  })

  it('enforces team.clocks.view', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    )
    const res = await GET(request(URL_BASE))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.clocks.view')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('locks a single-venue manager to their validated active venue and refuses another', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))

    const ok = await GET(
      request('/api/admin/swiftpos/timeclock?from=2026-12-16&to=2026-12-16', {
        'admin-active-venue': 'B',
      }),
    )
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    const refused = await GET(
      request(URL_BASE, { 'admin-active-venue': 'B' }),
    )
    expect(refused.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledTimes(1)
  })

  it('requires a venue for an ADMIN on ALL VENUES and refuses inaccessible venues', async () => {
    const all = await GET(
      request('/api/admin/swiftpos/timeclock?from=2026-12-16&to=2026-12-16', {
        'admin-active-venue': 'all',
      }),
    )
    expect(all.status).toBe(400)
    const allBody = await all.json()
    expect(allBody.error).toBe('VENUE IS REQUIRED')
    expect(allBody.code).toBe('VENUE_REQUIRED')

    const inaccessible = await GET(
      request('/api/admin/swiftpos/timeclock?venueId=C&from=2026-12-16&to=2026-12-16'),
    )
    expect(inaccessible.status).toBe(403)
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
  })

  it('validates the date range and returns 404 for a missing venue', async () => {
    const bad = await GET(
      request('/api/admin/swiftpos/timeclock?venueId=A&from=2026-12-32&to=2026-12-16'),
    )
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({
      error: 'FROM AND TO MUST BE YYYY-MM-DD DATES',
      code: 'INVALID_RANGE',
    })

    const reversed = await GET(
      request('/api/admin/swiftpos/timeclock?venueId=A&from=2026-12-17&to=2026-12-16'),
    )
    expect(reversed.status).toBe(400)
    expect((await reversed.json()).code).toBe('INVALID_RANGE')

    const tooWide = await GET(
      request('/api/admin/swiftpos/timeclock?venueId=A&from=2025-01-01&to=2026-12-16'),
    )
    expect(tooWide.status).toBe(400)
    const tooWideBody = await tooWide.json()
    expect(tooWideBody.error).toBe('DATE RANGE TOO WIDE — MAX 366 DAYS')
    expect(tooWideBody.code).toBe('INVALID_RANGE')
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()

    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const missing = await GET(request(URL_BASE))
    expect(missing.status).toBe(404)
  })

  it('returns 400 when SwiftPOS is not connected and 409 on an identity mismatch', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const notConnected = await GET(request(URL_BASE))
    expect(notConnected.status).toBe(400)
    expect(notConnected.headers.get('cache-control')).toContain('no-store')
    const notConnectedBody = await notConnected.json()
    expect(notConnectedBody.error).toContain('SWIFTPOS NOT CONNECTED')
    expect(notConnectedBody.code).toBe('NOT_CONNECTED')

    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A'))
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      service: 'OtherPOS',
      apiVersion: '1',
      authMode: 'none',
      message: 'NOT A SWIFTDOSNET ENDPOINT',
      canProceed: false,
    })
    const blocked = await GET(request(URL_BASE))
    expect(blocked.status).toBe(409)
    expect(blocked.headers.get('cache-control')).toContain('no-store')
    expect((await blocked.json()).error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
  })

  it('maps vendor failures to 200 envelopes with the vendor reason and no-store (#427)', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    const scoped = await GET(request(URL_BASE))
    const scopedBody = await scoped.json()
    expect(scoped.status).toBe(200)
    expect(scoped.headers.get('cache-control')).toContain('no-store')
    expect(scopedBody).toEqual({
      state: 'AUTH_FAILED',
      error:
        'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
      authFailed: true,
      vendorCode: 'SCOPE_DENIED',
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const auth = await GET(request(URL_BASE))
    const authBody = await auth.json()
    expect(auth.status).toBe(200)
    expect(auth.headers.get('cache-control')).toContain('no-store')
    expect(authBody).toEqual({
      state: 'AUTH_FAILED',
      error: 'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
      authFailed: true,
      vendorCode: 'AUTH_INVALID',
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', null),
    )
    const noCode = await GET(request(URL_BASE))
    const noCodeBody = await noCode.json()
    expect(noCode.status).toBe(200)
    expect(noCodeBody).toEqual({
      state: 'AUTH_FAILED',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      authFailed: true,
    })
    expect('vendorCode' in noCodeBody).toBe(false)

    mocks.fetchTimeClock.mockRejectedValueOnce(new Error('connection refused'))
    const down = await GET(request(URL_BASE))
    const downBody = await down.json()
    expect(down.status).toBe(200)
    expect(down.headers.get('cache-control')).toContain('no-store')
    expect(downBody.state).toBe('UNAVAILABLE')
    expect(downBody.error).toContain('COULD NOT REACH SWIFTDOSNET')
  })

  it('names the running vendor build on NOT_AVAILABLE / SCOPE_DENIED envelopes (#435)', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({ ...OK_IDENTITY, build: 'V2.2.1' })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    let res = await GET(request(URL_BASE))
    let body = await res.json()
    expect(body).toEqual({
      state: 'NOT_AVAILABLE',
      error:
        'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — BUILD V2.2.1',
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(403, 'SwiftDOSnet returned 403 Forbidden', 'SCOPE_DENIED'),
    )
    res = await GET(request(URL_BASE))
    body = await res.json()
    expect(body).toEqual({
      state: 'AUTH_FAILED',
      error: 'TOKEN NOT ALLOWED FOR TIME CLOCK — CHECK ITS SCOPE (SCOPE_DENIED) — BUILD V2.2.1',
      authFailed: true,
      vendorCode: 'SCOPE_DENIED',
    })

    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    res = await GET(request(URL_BASE))
    body = await res.json()
    expect(body).toEqual({
      state: 'AUTH_FAILED',
      error: 'TIME CLOCK REJECTED THE SWIFTPOS TOKEN — CHECK OR ROTATE IT (AUTH_INVALID)',
      authFailed: true,
      vendorCode: 'AUTH_INVALID',
    })
  })
})

describe('GET /api/admin/swiftpos/timeclock live + committed import (#397)', () => {
  const REPORT = parseTimeClockReport({
    sources: { touch: { state: 'live', note: null }, sales: { provider: 'sqlserver' } },
    live: [
      {
        id: 12,
        clockingGuid: 'guid-live',
        source: 'live',
        clerk: 17,
        clerkName: 'Jane Doe',
        clockOn: '2026-12-16 08:00:00',
        clockOff: null,
        breaks: [],
        location: 1,
        locationName: 'MAIN BAR',
        role: 'BARISTA',
      },
      { id: 13, clerk: 55, clerkName: 'NEW PERSON', clockOn: '2026-12-16 08:00:00' },
      { id: 14, clerk: 99, clerkName: 'DUP PERSON', clockOn: '2026-12-16 08:00:00' },
    ],
    committed: [
      {
        id: 9001,
        clockingGuid: 'GUID-NEW',
        clerk: 17,
        clerkName: 'Jane Doe',
        clockOn: '2026-12-16 08:00:00',
        clockOff: '2026-12-16 16:30:00',
        breaks: [
          { start: '2026-12-16 12:00:00', end: '2026-12-16 12:30:00' },
          { start: '2026-12-16 15:00:00', end: '2026-12-16 15:15:00' },
        ],
        shiftNotes: '  note here  ',
      },
      {
        id: 9002,
        clockingGuid: 'GUID-UPD',
        clerk: 18,
        clerkName: 'John Smith',
        clockOn: '2026-12-16 09:00:00',
        clockOff: '2026-12-16 17:00:00',
        breaks: [{ start: '2026-12-16 13:00:00', end: '2026-12-16 13:30:00' }],
        shiftNotes: 'UPDATED NOTE',
      },
      {
        id: 9003,
        clockingGuid: 'GUID-APP',
        clerk: 18,
        clerkName: 'John Smith',
        clockOn: '2026-12-16 07:00:00',
        clockOff: '2026-12-16 15:00:00',
      },
      { id: 9004, clockingGuid: 'GUID-77', clerk: 77, clerkName: 'UNKNOWN', clockOn: '2026-12-16 08:00:00' },
      { id: 9005, clockingGuid: 'GUID-BAD', clerk: 17, clockOn: 'not a time' },
    ],
    truncated: { live: false, committed: true },
  })

  it('returns live clocks + unmatched clerks and imports committed rows idempotently', async () => {
    mocks.fetchTimeClock.mockResolvedValue(REPORT)
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      {
        id: 'tc-upd',
        swiftPosClockId: 'guid-upd',
        approvalStatus: 'PENDING',
        deletedAt: null,
        clockOut: null,
        breaksMinutes: 0,
        note: null,
        isActive: true,
      },
      {
        id: 'tc-app',
        swiftPosClockId: 'guid-app',
        approvalStatus: 'APPROVED',
        deletedAt: null,
        clockOut: new Date('2026-12-16T03:00:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
      },
    ])

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toMatchObject({
      venueId: 'A',
      venueName: 'VENUE A',
      from: '2026-12-16',
      to: '2026-12-16',
      timezone: 'Pacific/Auckland',
      cached: false,
      touch: { state: 'live', note: null },
      liveTruncated: false,
    })
    expect(body.live).toHaveLength(1)
    expect(body.live[0]).toMatchObject({
      staffId: 's1',
      staffName: 'JANE DOE',
      source: 'live',
      clockOn: '2026-12-15T19:00:00.000Z',
      clockOnLocal: '08:00',
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      breakState: 'WORKING',
    })
    expect(body.unmatchedClerks).toEqual([
      {
        clerk: '55',
        clerkName: 'NEW PERSON',
        sources: ['live'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
      {
        clerk: '77',
        clerkName: 'UNKNOWN',
        sources: ['committed'],
        reason: 'UNMATCHED',
        candidateCount: 0,
      },
      {
        clerk: '99',
        clerkName: 'DUP PERSON',
        sources: ['live'],
        reason: 'AMBIGUOUS',
        candidateCount: 2,
      },
    ])

    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          venueId: { in: ['A'] },
          swiftPosClockId: { in: ['guid-new', 'guid-upd', 'guid-app'] },
        },
      }),
    )
    expect(mocks.resolveClockPosition).toHaveBeenCalledWith(
      's1',
      'A',
      new Date('2026-12-15T19:00:00.000Z'),
    )
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledWith({
      data: {
        staffId: 's1',
        venueId: 'A',
        positionId: 'pos-1',
        clockIn: new Date('2026-12-15T19:00:00.000Z'),
        clockOut: new Date('2026-12-16T03:30:00.000Z'),
        isActive: false,
        geoValid: true,
        note: 'note here',
        source: 'SWIFTPOS',
        approvalStatus: 'PENDING',
        breaksMinutes: 45,
        swiftPosClockId: 'guid-new',
        swiftPosLocationId: null,
        swiftPosLocationName: null,
      },
    })
    expect(mocks.prisma.timeClock.update).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.timeClock.update).toHaveBeenCalledWith({
      where: { id: 'tc-upd' },
      data: {
        clockOut: new Date('2026-12-16T04:00:00.000Z'),
        isActive: false,
        breaksMinutes: 30,
        note: 'UPDATED NOTE',
      },
    })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(body.import).toMatchObject({
      committed: 3,
      created: 1,
      updated: 1,
      unchanged: 0,
      pending: [],
      truncated: true,
    })
    expect(body.import.skipped).toEqual([
      expect.objectContaining({ swiftPosClockId: 'guid-app', reason: 'APPROVED' }),
      expect.objectContaining({ swiftPosClockId: 'guid-bad', reason: 'INVALID' }),
    ])
    // GUID is the stored identity, never the vendor integer id.
    expect(body.import.skipped[0]).not.toHaveProperty('id')
  })

  it('handles a Touch-unavailable partial 200 and still imports committed rows', async () => {
    const note = 'Live Table Tracking is not configured — showing the last mirrored snapshot.'
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: {
          touch: { state: 'unavailable', note },
          sales: { provider: 'sqlserver' },
        },
        live: [],
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-PARTIAL',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:00:00',
            breaks: [],
          },
        ],
        truncated: { live: false, committed: false },
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.touch).toEqual({ state: 'unavailable', note })
    expect(body.live).toEqual([])
    expect(body.liveTruncated).toBe(false)
    expect(body.import).toMatchObject({
      committed: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      pending: [],
      truncated: false,
    })
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        swiftPosClockId: 'guid-partial',
        source: 'SWIFTPOS',
        approvalStatus: 'PENDING',
      }),
    })
  })

  it('surfaces committed truncation in the import summary even when no rows were returned', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live', note: null } },
        live: [],
        committed: [],
        truncated: { live: false, committed: true },
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.import).toMatchObject({
      committed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      pending: [],
      truncated: true,
    })
  })

  it('keys committed rows by lowercased GUID with zero-GUID and missing-GUID vendor id fallbacks', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live', note: null } },
        committed: [
          {
            id: 9010,
            clockingGuid: 'ABCDEF00-0000-0000-0000-000000000001',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 12:00:00',
          },
          {
            id: 9011,
            clockingGuid: '00000000-0000-0000-0000-000000000000',
            clerk: 18,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 12:00:00',
          },
          {
            id: 9012,
            clockingGuid: null,
            clerk: 18,
            clockOn: '2026-12-16 09:00:00',
            clockOff: '2026-12-16 13:00:00',
          },
        ],
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.import).toMatchObject({ committed: 3, created: 3 })
    const created = mocks.prisma.timeClock.create.mock.calls as Array<
      [{ data: { swiftPosClockId: string } }]
    >
    expect(created.map(([arg]) => arg.data.swiftPosClockId)).toEqual([
      'abcdef00-0000-0000-0000-000000000001',
      '9011',
      '9012',
    ])
  })

  it('maps a committed ProblemDetails 500 to a 200 UNAVAILABLE envelope with detail and no-store', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(
        500,
        'SwiftDOSnet returned 500 Internal Server Error — Time clock is unavailable: SALES DB OFFLINE',
      ),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.state).toBe('UNAVAILABLE')
    expect(body.error).toContain('Time clock is unavailable: SALES DB OFFLINE')
  })

  it('does not import a committed row still open — reports it as pending until ClockOff', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        committed: [
          {
            id: 9002,
            clerk: 18,
            clockOn: '2026-12-16 09:00:00',
            clockOff: null,
            breaks: [],
          },
        ],
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.findMany).not.toHaveBeenCalled()
    expect(body.import).toMatchObject({
      committed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      pending: [
        {
          swiftPosClockId: '9002',
          clerk: '18',
          clerkName: null,
          staffName: 'JOHN SMITH',
          clockIn: '2026-12-15T20:00:00.000Z',
          staffId: 's2',
          role: null,
          locationName: null,
          clockOnLocal: '09:00',
          breaksMinutes: 0,
          breakState: 'WORKING',
          breakSinceLocal: null,
          payRate: null,
        },
      ],
    })
  })

  it('skips a manager-edited PENDING row instead of reverting the edit', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-EDIT',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:30:00',
            breaks: [],
          },
        ],
      }),
    )
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      {
        id: 'tc-edit',
        swiftPosClockId: 'guid-edit',
        approvalStatus: 'PENDING',
        deletedAt: null,
        clockOut: new Date('2026-12-16T03:30:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
        _count: { timeClockEdits: 1 },
      },
    ])

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.prisma.timeClock.update).not.toHaveBeenCalled()
    expect(body.import).toMatchObject({ committed: 1, created: 0, updated: 0, unchanged: 0 })
    expect(body.import.skipped).toEqual([
      expect.objectContaining({ swiftPosClockId: 'guid-edit', reason: 'EDITED' }),
    ])
  })

  it('tolerates a concurrent import race (P2002) without failing the request', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-RACE',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:00:00',
            breaks: [],
          },
        ],
      }),
    )
    mocks.prisma.timeClock.create.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed on the fields: (`venueId`,`swiftPosClockId`)'), {
        code: 'P2002',
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.import).toMatchObject({
      committed: 1,
      created: 0,
      updated: 0,
      unchanged: 0,
      raceSkipped: 1,
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns a generic 500 when the local import fails (never a vendor reachability error)', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-DB',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:00:00',
            breaks: [],
          },
        ],
      }),
    )
    mocks.prisma.timeClock.create.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED postgres://secret@db:5432'),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.error).toBe('COULD NOT IMPORT SWIFTPOS TIME CLOCKS — TRY AGAIN')
    const text = JSON.stringify(body)
    expect(text).not.toContain('ECONNREFUSED')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('SWIFTDOSNET')
  })

  it('returns a friendly 200 NOT_AVAILABLE envelope when the vendor timeclock endpoint is missing (404)', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body).toEqual({
      state: 'NOT_AVAILABLE',
      error:
        'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — SWIFTDOSNET BUILD UNKNOWN (CHECK v2.2.1 OR NEWER)',
    })
    expect(JSON.stringify(body)).not.toContain('COULD NOT REACH')
  })

  it('surfaces live truncation and a live row with no clerk number', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        live: [
          {
            id: 22,
            clerkName: 'MYSTERY PERSON',
            clockOn: '2026-12-16 08:00:00',
            clockOff: null,
          },
        ],
        truncated: { live: true, committed: false },
      }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.liveTruncated).toBe(true)
    expect(body.live).toEqual([])
    expect(body.unmatchedClerks).toEqual([
      {
        clerk: '',
        clerkName: 'MYSTERY PERSON',
        sources: ['live'],
        reason: 'MISSING_CLERK',
        candidateCount: 0,
      },
    ])
  })

  it('does not rewrite a re-synced row that is already current (no duplicate, no update)', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-IDEM',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:00:00',
            breaks: [],
          },
        ],
      }),
    )
    mocks.prisma.timeClock.findMany.mockResolvedValueOnce([])
    mocks.prisma.timeClock.findMany.mockResolvedValueOnce([
      {
        id: 'tc-1',
        swiftPosClockId: 'guid-idem',
        approvalStatus: 'PENDING',
        deletedAt: null,
        clockOut: new Date('2026-12-16T03:00:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
      },
    ])

    const first = await GET(request(URL_BASE))
    expect((await first.json()).import).toMatchObject({ created: 1, updated: 0, unchanged: 0 })
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledTimes(1)

    const second = await GET(request(URL_BASE))
    const secondBody = await second.json()
    expect(secondBody.import).toMatchObject({ created: 0, updated: 0, unchanged: 1, raceSkipped: 0 })
    expect(mocks.prisma.timeClock.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.timeClock.update).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/timeclock finished Touch clocks awaiting commit (#445)', () => {
  const FINISHED_REPORT = parseTimeClockReport({
    sources: { touch: { state: 'live', note: null } },
    live: [],
    committed: [],
    finished: [
      {
        id: 51,
        clockingGuid: 'GUID-FIN-1',
        clerk: 17,
        clerkName: 'Jane Doe',
        clockOn: '2026-12-15 22:00:00',
        clockOff: '2026-12-16 06:30:00',
        breaks: [{ start: '2026-12-16 02:00:00', end: '2026-12-16 02:30:00' }],
        location: 1,
        locationName: 'MAIN BAR',
        role: 'BARISTA',
      },
      {
        id: 52,
        clockingGuid: null,
        clerk: 18,
        clockOn: '2026-12-16 09:00:00',
        clockOff: '2026-12-16 12:00:00',
      },
    ],
    truncated: { live: false, committed: false, finished: true },
  })

  it('returns read-only finished rows with truncation, flags no-GUID rows and never imports them', async () => {
    mocks.fetchTimeClock.mockResolvedValue(FINISHED_REPORT)

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.finishedSupported).toBe(true)
    expect(body.finishedTruncated).toBe(true)
    expect(body.finished.map((row: { id: string }) => row.id)).toEqual(['52', '51'])
    expect(body.finished[0]).toMatchObject({
      staffId: 's2',
      staffName: 'JOHN SMITH',
      source: 'live',
      clockOnLocal: '09:00',
      clockOffLocal: '12:00',
      workedMinutes: 180,
      noGuid: true,
    })
    expect(body.finished[1]).toMatchObject({
      staffId: 's1',
      staffName: 'JANE DOE',
      clockOnLocal: '22:00',
      clockOffLocal: '06:30',
      breaksMinutes: 30,
      locationName: 'MAIN BAR',
      role: 'BARISTA',
      noGuid: false,
    })
    expect(body.import).toMatchObject({ committed: 0, created: 0, updated: 0, unchanged: 0 })
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
    expect(mocks.prisma.timeClock.update).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    // Only the real GUID is looked up locally — never a Touch id.
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: { in: ['A'] }, swiftPosClockId: { in: ['guid-fin-1'] } },
      }),
    )
  })

  it('suppresses a finished row whose ClockingGUID already exists as a local TimeClock.swiftPosClockId', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        finished: [
          {
            id: 51,
            clockingGuid: 'GUID-LOCAL',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 12:00:00',
          },
          {
            id: 9001,
            clerk: 18,
            clockOn: '2026-12-16 09:00:00',
            clockOff: '2026-12-16 13:00:00',
          },
        ],
      }),
    )
    mocks.prisma.timeClock.findMany.mockResolvedValueOnce([
      {
        id: 'tc-local',
        swiftPosClockId: 'guid-local',
        approvalStatus: 'PENDING',
        deletedAt: null,
        clockOut: new Date('2026-12-16T00:00:00.000Z'),
        breaksMinutes: 0,
        note: null,
        isActive: false,
      },
    ])

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: { in: ['A'] }, swiftPosClockId: { in: ['guid-local'] } },
      }),
    )
    // Only the no-GUID row remains (and is not matched against the local key
    // by its Touch id).
    expect(body.finished).toHaveLength(1)
    expect(body.finished[0]).toMatchObject({ id: '9001', noGuid: true })
    expect(mocks.prisma.timeClock.create).not.toHaveBeenCalled()
  })

  it('still answers 200 with finishedSupported=false when the vendor build omits `finished`', async () => {
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({ sources: { touch: { state: 'live' } }, live: [], committed: [] }),
    )

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.finished).toEqual([])
    expect(body.finishedTruncated).toBe(false)
    expect(body.finishedSupported).toBe(false)
    expect(body.import).toMatchObject({ committed: 0, created: 0, updated: 0, unchanged: 0 })
    expect(mocks.prisma.timeClock.findMany).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/swiftpos/timeclock vendor cache', () => {
  it('serves a repeated read from cache with original fetchedAt, still runs guards, and ?refresh=1 bypasses', async () => {
    const first = await GET(request(URL_BASE))
    const firstBody = await first.json()
    const second = await GET(request(URL_BASE))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(firstBody.cached).toBe(false)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(1)
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)

    await GET(request(`${URL_BASE}&refresh=1`))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(2)
  })

  it('misses for a different range, venue or credential fingerprint', async () => {
    await GET(request(URL_BASE))
    await GET(request('/api/admin/swiftpos/timeclock?venueId=A&from=2026-12-15&to=2026-12-16'))
    await GET(request('/api/admin/swiftpos/timeclock?venueId=B&from=2026-12-16&to=2026-12-16'))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(3)

    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret('sdos_TimeClockTokenA'),
      }),
    )
    await GET(request(URL_BASE))
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: encryptSecret('sdos_TimeClockTokenB'),
      }),
    )
    await GET(request(URL_BASE))
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(5)
  })

  it('does not cache a vendor failure', async () => {
    mocks.fetchTimeClock.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(URL_BASE))
    expect(failed.status).toBe(200)
    expect((await failed.json()).state).toBe('UNAVAILABLE')

    mocks.fetchTimeClock.mockResolvedValue(EMPTY_REPORT)
    const second = await GET(request(URL_BASE))
    expect(second.status).toBe(200)
    expect((await second.json()).state).toBeUndefined()
    expect(mocks.fetchTimeClock).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/swiftpos/timeclock — shared SwiftPOS source + shared staff (#423)', () => {
  const SOURCE = {
    id: 'SRC',
    name: 'SOURCE VENUE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosBaseUrl: 'http://swift-source:5080',
    swiftPosAuthMode: 'NONE',
    swiftPosAuthToken: null,
    swiftPosTokenUpdatedAt: null,
    swiftPosTradingDayStart: '06:00',
    swiftPosSalesPullTime: '06:05',
    swiftPosSalesRefreshMinutes: 5,
    swiftPosDocketRefreshSeconds: 5,
  }

  it('reads SwiftPOS time clocks through the shared source, still importing into the consumer venue', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
      }),
    )
    const res = await GET(request(URL_BASE))
    expect(res.status).toBe(200)
    expect(mocks.fetchTimeClock).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      '2026-12-16',
      '2026-12-16',
    )
  })

  it('fails closed when the shared source is not sharing SWIFTPOS', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      }),
    )
    const res = await GET(request(URL_BASE))
    expect(res.status).toBe(409)
    expect(mocks.fetchTimeClock).not.toHaveBeenCalled()
  })

  it('matches clerks against shared staff whose home venue shares STAFF', async () => {
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      { id: 'HOME', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: { staff: true } },
    ])
    mocks.prisma.staff.findMany.mockResolvedValueOnce(STAFF)
    const res = await GET(request(URL_BASE))
    expect(res.status).toBe(200)
    const where = mocks.prisma.staff.findMany.mock.calls.at(-1)?.[0]?.where
    expect(JSON.stringify(where)).toContain('staffVenues')
    expect(JSON.stringify(where)).toContain('HOME')
  })
})

describe('GET /api/admin/swiftpos/timeclock — shared-family location scope + skips (#483)', () => {
  const VENUE_A_ROW = {
    id: 'A',
    name: 'VENUE A',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: null,
    swiftPosLocationIds: ['1'],
    swiftPosLastCheck: null,
  }
  const VENUE_B_ROW = {
    id: 'B',
    name: 'VENUE B',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { swiftpos: true },
    sharedSwiftPosVenueId: 'A',
    swiftPosLocationIds: ['2'],
    swiftPosLastCheck: null,
  }

  it('returns locationScope, skipped location summaries and importedElsewhere for a shared family', async () => {
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'A') return [VENUE_A_ROW]
        if (args?.where?.OR) return [VENUE_A_ROW, VENUE_B_ROW]
        return []
      },
    )
    mocks.prisma.staff.findMany.mockResolvedValue(STAFF)
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        sources: { touch: { state: 'live' } },
        live: [
          { id: 1, clerk: 17, clockOn: '2026-12-16 09:00:00', location: 1 },
          { id: 2, clerk: 18, clockOn: '2026-12-16 09:00:00', location: 2 },
          { id: 3, clerk: 18, clockOn: '2026-12-16 09:30:00', location: 9 },
        ],
        committed: [
          {
            id: 9001,
            clockingGuid: 'GUID-NEW-A',
            clerk: 17,
            clockOn: '2026-12-16 08:00:00',
            clockOff: '2026-12-16 16:00:00',
            location: 1,
          },
        ],
      }),
    )
    mocks.prisma.timeClock.findMany.mockResolvedValue([])

    const res = await GET(request(URL_BASE))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.locationScope).toEqual({
      mode: 'SHARED',
      configured: ['1'],
      ownLocations: [{ id: '1', name: '' }],
      conflicts: [],
      warnings: [],
    })
    expect(body.outOfLocation.count).toBe(1)
    expect(body.outOfLocation.groups[0]).toMatchObject({
      location: '2',
      verdict: 'OTHER',
      venueId: 'B',
      venueName: 'VENUE B',
    })
    expect(body.unmappedLocation.count).toBe(1)
    expect(body.unmappedLocation.groups[0]).toMatchObject({
      location: '9',
      verdict: 'UNMAPPED',
    })
    expect(body.import.importedElsewhere).toEqual({ count: 0, rows: [] })
    expect(body.import.created).toBe(1)
  })

  it('returns a conflict warning when two family venues claim the same location', async () => {
    const conflictB = { ...VENUE_B_ROW, swiftPosLocationIds: ['1', '2'] }
    mocks.prisma.venue.findMany.mockImplementation(
      async (args: { where?: Record<string, unknown>; take?: number }) => {
        if (args?.take === 1 && args?.where?.id === 'A') return [VENUE_A_ROW]
        if (args?.where?.OR) return [VENUE_A_ROW, conflictB]
        return []
      },
    )
    mocks.fetchTimeClock.mockResolvedValue(
      parseTimeClockReport({
        live: [{ id: 1, clerk: 17, clockOn: '2026-12-16 09:00:00', location: 1 }],
      }),
    )
    const res = await GET(request(URL_BASE))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.locationScope.conflicts).toEqual([
      { locationKey: '1', venueIds: ['A', 'B'], venueNames: ['VENUE A', 'VENUE B'] },
    ])
    expect(body.locationScope.warnings).toContain(
      'LOCATION 1 CLAIMED BY VENUE A AND VENUE B — CLOCKS NOT IMPORTED',
    )
    expect(body.live).toEqual([])
    expect(body.outOfLocation.groups[0]).toMatchObject({
      location: '1',
      verdict: 'AMBIGUOUS',
      venueNames: ['VENUE A', 'VENUE B'],
    })
  })
})
