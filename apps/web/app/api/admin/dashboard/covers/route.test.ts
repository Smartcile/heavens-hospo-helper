import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  fetchCoversReport: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    booking: { aggregate: vi.fn() },
    event: { aggregate: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccessAtVenue: mocks.canAccessAtVenue,
}))
vi.mock('@/lib/swiftpos.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/swiftpos.server')>()
  return { ...actual, fetchCoversReport: mocks.fetchCoversReport }
})
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

import { GET } from './route'
import { SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE } from '@/lib/swiftpos-covers.server'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { resetSwiftPosRouteCaches } from '@/lib/swiftpos-route-cache.server'

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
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
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesRefreshMinutes: 5,
  swiftPosLastCheck: null,
  ...overrides,
})

const OK_IDENTITY = {
  status: 'OK',
  service: 'SwiftDOSNet',
  apiVersion: '1',
  authMode: 'none',
  message: 'SWIFTDOSNET — API 1 — AUTH NONE',
  canProceed: true,
}

const MISMATCH_IDENTITY = {
  status: 'MISMATCH',
  service: 'OtherPOS',
  apiVersion: '1',
  authMode: 'none',
  message: 'NOT A SWIFTDOSNET ENDPOINT',
  canProceed: false,
}

const TOTALS = {
  key: 'TOTAL',
  label: 'Total',
  adultCovers: 20,
  childCovers: 3,
  covers: 23,
  receipts: 10,
  coversPerReceipt: 2.3,
  gross: 460.5,
  avgSpendPerCover: 20.02,
}

const ROW = {
  key: '2026-12-15',
  label: '2026-12-15',
  adultCovers: 20,
  childCovers: 3,
  covers: 23,
  receipts: 10,
  coversPerReceipt: 2.3,
  gross: 460.5,
  avgSpendPerCover: 20.02,
}

const REPORT = {
  groupBy: 'day',
  rows: [ROW],
  totals: TOTALS,
  comparison: null,
  truncated: false,
}

const TODAY_DATE = '2026-12-15T00:00:00.000Z'

beforeEach(() => {
  vi.clearAllMocks()
  resetSwiftPosRouteCaches()
  vi.useFakeTimers()
  // 14:00 on 15 Dec in Pacific/Auckland (NZDT) — trading day 2026-12-15.
  vi.setSystemTime(new Date('2026-12-15T01:00:00Z'))
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.resolveSwiftPosIdentity.mockResolvedValue(OK_IDENTITY)
  mocks.fetchCoversReport.mockResolvedValue(REPORT)
  mocks.prisma.venue.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(venue(where.id)),
  )
  mocks.prisma.venue.findMany.mockImplementation(
    ({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(where.id.in.map((id) => venue(id))),
  )
  mocks.prisma.booking.aggregate.mockResolvedValue({ _sum: { partySize: 24 } })
  mocks.prisma.event.aggregate.mockResolvedValue({ _sum: { guestCount: 60 } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('GET /api/admin/dashboard/covers guards and venue scope', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/dashboard/covers'))).status).toBe(401)
  })

  it('returns the guardAccess denial with no venue or vendor call', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    )
    const res = await GET(request('/api/admin/dashboard/covers'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('checks ops.inventory.view at the resolved venue before any venue or vendor read', async () => {
    mocks.canAccessAtVenue.mockResolvedValueOnce(false)
    const res = await GET(request('/api/admin/dashboard/covers?venueId=B'))
    expect(res.status).toBe(403)
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'B', 'ops.inventory.view')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('uses the manager active venue and refuses an explicit other venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))

    const res = await GET(
      request('/api/admin/dashboard/covers', { 'admin-active-venue': 'B' }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.venueId).toBe('B')
    expect(body.venueName).toBe('VENUE B')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )

    // #631: a multi-venue manager may act on either accessible venue.
    const explicit = await GET(
      request('/api/admin/dashboard/covers?venueId=A', { 'admin-active-venue': 'B' }),
    )
    expect(explicit.status).toBe(200)
    expect((await explicit.json()).venueId).toBe('A')
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('lets an admin read an accessible venue and refuses an inaccessible one', async () => {
    const ok = await GET(request('/api/admin/dashboard/covers?venueId=B'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).venueId).toBe('B')

    const refused = await GET(request('/api/admin/dashboard/covers?venueId=C'))
    expect(refused.status).toBe(403)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })

  it('treats any multi-venue session as ALL-capable regardless of the legacy role label', async () => {
    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/dashboard/covers', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(mocks.prisma.venue.findMany).toHaveBeenCalled()
  })

  it('keeps the single-venue path for an explicit venueId under the ALL cookie', async () => {
    const res = await GET(
      request('/api/admin/dashboard/covers?venueId=B', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.venueId).toBe('B')
    expect(mocks.prisma.venue.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })

  it('lets a multi-venue manager use ALL VENUES (#631)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/dashboard/covers', { 'admin-active-venue': 'all' }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(mocks.prisma.venue.findMany).toHaveBeenCalled()
  })

  it('returns 404 when the venue does not exist', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('/api/admin/dashboard/covers'))
    expect(res.status).toBe(404)
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('returns NOT_CONFIGURED (200) when the venue has no SwiftDOSnet URL', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(venue('A', { swiftPosBaseUrl: null }))
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('NOT_CONFIGURED')
    expect(body.error).toContain('SWIFT POS NOT CONNECTED')
    expect(mocks.resolveSwiftPosIdentity).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('returns AUTH_FAILED on identity mismatch before the cache, vendor or local read', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.error).toBe('NOT A SWIFTDOSNET ENDPOINT')
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
    expect(mocks.prisma.booking.aggregate).not.toHaveBeenCalled()
  })

  it('re-checks identity before a cached hit: a later MISMATCH returns AUTH_FAILED with no vendor call', async () => {
    const first = await GET(request('/api/admin/dashboard/covers'))
    expect(first.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)

    mocks.resolveSwiftPosIdentity.mockResolvedValue(MISMATCH_IDENTITY)
    const second = await GET(request('/api/admin/dashboard/covers'))
    const body = await second.json()
    expect(second.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/admin/dashboard/covers trading day + booked pax', () => {
  it('uses the venue trading day (before 06:00 is the previous day) for both vendor and local reads', async () => {
    // 05:30 on 16 Dec local (NZDT) → still the 15 Dec trading day.
    vi.setSystemTime(new Date('2026-12-15T16:30:00Z'))

    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.date).toBe('2026-12-15')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '06:00',
      label: 'TRADING DAY 2026-12-15 · 06:00–06:00',
    })
    const day = new Date(TODAY_DATE)
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(expect.any(Object), {
      from: '2026-12-15',
      to: '2026-12-15',
      groupBy: 'day',
      location: null,
      terminal: null,
      clerk: null,
      table: null,
      compareFrom: null,
      compareTo: null,
    })
    expect(mocks.prisma.booking.aggregate).toHaveBeenCalledWith({
      where: {
        venueId: 'A',
        deletedAt: null,
        date: day,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        source: { notIn: ['EVENT'] },
      },
      _sum: { partySize: true },
    })
    expect(mocks.prisma.event.aggregate).toHaveBeenCalledWith({
      where: {
        venueId: 'A',
        deletedAt: null,
        eventDate: day,
        status: { in: ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'] },
      },
      _sum: { guestCount: true },
    })
  })

  it('honours the venue trading-day start and clamps/defaults refreshMinutes', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosTradingDayStart: '08:00', swiftPosSalesRefreshMinutes: 15 }),
    )
    // 07:00 local on 16 Dec → still the 15 Dec trading day with an 08:00 start.
    vi.setSystemTime(new Date('2026-12-15T18:00:00Z'))

    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()

    expect(body.date).toBe('2026-12-15')
    expect(body.tradingDay).toEqual({
      date: '2026-12-15',
      start: '08:00',
      label: 'TRADING DAY 2026-12-15 · 08:00–08:00',
    })
    expect(body.refreshMinutes).toBe(15)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosSalesRefreshMinutes: 999 }),
    )
    const clamped = await GET(request('/api/admin/dashboard/covers'))
    expect((await clamped.json()).refreshMinutes).toBe(60)

    resetSwiftPosRouteCaches()
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosSalesRefreshMinutes: null }),
    )
    const fallback = await GET(request('/api/admin/dashboard/covers'))
    expect((await fallback.json()).refreshMinutes).toBe(5)
  })

  it('returns today’s covers overview against local booked pax', async () => {
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body).toMatchObject({
      state: 'OK',
      venueId: 'A',
      venueName: 'VENUE A',
      date: '2026-12-15',
      timezone: 'Pacific/Auckland',
      refreshMinutes: 5,
      cached: false,
      bookedPax: 84,
      posCovers: 23,
      adultCovers: 20,
      childCovers: 3,
      receipts: 10,
      gross: 460.5,
      coversPerReceipt: 2.3,
      spendPerCover: 20.02,
      walkIns: -61,
      counterOnly: false,
      partial: false,
      truncated: false,
      complete: true,
    })
    expect(typeof body.fetchedAt).toBe('string')
    expect(Number.isNaN(new Date(body.fetchedAt).getTime())).toBe(false)
    expect(body).not.toHaveProperty('durationMs')
    expect(body).not.toHaveProperty('rows')
  })

  it('preserves truncated reports without treating them as complete', async () => {
    mocks.fetchCoversReport.mockResolvedValue({ ...REPORT, truncated: true })
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.truncated).toBe(true)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(false)
    expect(body.posCovers).toBe(23)
  })

  it('still returns POS covers as PARTIAL when the local booked-pax read fails', async () => {
    mocks.prisma.booking.aggregate.mockRejectedValue(new Error('db down'))
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.bookedPax).toBeNull()
    expect(body.walkIns).toBeNull()
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.posCovers).toBe(23)
    expect(body.spendPerCover).toBe(20.02)
  })

  it('never invents covers from receipts (counter/takeaway only)', async () => {
    mocks.fetchCoversReport.mockResolvedValue({
      ...REPORT,
      totals: {
        ...TOTALS,
        covers: 0,
        adultCovers: 0,
        childCovers: 0,
        receipts: 12,
        gross: 180,
        coversPerReceipt: null,
        avgSpendPerCover: null,
      },
    })
    const res = await GET(request('/api/admin/dashboard/covers'))
    const body = await res.json()
    expect(body.state).toBe('OK')
    expect(body.posCovers).toBe(0)
    expect(body.receipts).toBe(12)
    expect(body.counterOnly).toBe(true)
    expect(body.spendPerCover).toBeNull()
    expect(body.walkIns).toBe(-84)
  })
})

describe('GET /api/admin/dashboard/covers error mapping', () => {
  const url = '/api/admin/dashboard/covers'

  it('maps a vendor auth failure to 200 AUTH_FAILED with the vendor code and no totals', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(401, 'SwiftDOSnet returned 401 Unauthorized', 'AUTH_INVALID'),
    )
    const res = await GET(request(url))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.authFailed).toBe(true)
    expect(body.vendorCode).toBe('AUTH_INVALID')
    expect(body.error).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
    expect(body).not.toHaveProperty('posCovers')
  })

  it('maps a missing covers endpoint (vendor 404) to 502 ERROR', async () => {
    mocks.fetchCoversReport.mockRejectedValue(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const res = await GET(request(url))
    const body = await res.json()
    expect(res.status).toBe(502)
    expect(body.state).toBe('ERROR')
    expect(body.error).toBe(SWIFTPOS_COVERS_UNAVAILABLE_MESSAGE)
    expect(body).not.toHaveProperty('posCovers')
  })

  it('maps a vendor 400/500/network failure to 502 ERROR — never an empty OK report', async () => {
    mocks.fetchCoversReport.mockRejectedValueOnce(
      new SwiftPosHttpError(400, 'SwiftDOSnet returned 400 Bad Request — bad range'),
    )
    const bad = await GET(request(url))
    expect(bad.status).toBe(502)
    expect((await bad.json()).state).toBe('ERROR')

    mocks.fetchCoversReport.mockRejectedValueOnce(
      new SwiftPosHttpError(503, 'SwiftDOSnet returned 503 Service Unavailable — SQL is down'),
    )
    const down = await GET(request(url))
    const downBody = await down.json()
    expect(down.status).toBe(502)
    expect(downBody.state).toBe('ERROR')
    expect(downBody.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(downBody.error).toContain('SQL is down')
    expect(downBody).not.toHaveProperty('posCovers')

    mocks.fetchCoversReport.mockRejectedValueOnce(new Error('connection refused'))
    const network = await GET(request(url))
    const networkBody = await network.json()
    expect(network.status).toBe(502)
    expect(networkBody.state).toBe('ERROR')
    expect(networkBody.error).toContain('connection refused')
  })

  it('does not cache a failed vendor read', async () => {
    mocks.fetchCoversReport.mockRejectedValueOnce(new Error('connection refused'))
    const failed = await GET(request(url))
    expect(failed.status).toBe(502)

    mocks.fetchCoversReport.mockResolvedValue(REPORT)
    const second = await GET(request(url))
    expect(second.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/admin/dashboard/covers cache (#374)', () => {
  const url = '/api/admin/dashboard/covers'

  it('serves a repeated read from the shared covers cache and keeps fetchedAt + guards', async () => {
    const first = await GET(request(url))
    const firstBody = await first.json()
    const second = await GET(request(url))
    const secondBody = await second.json()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
    // Guards still run on a cached hit.
    expect(mocks.getServerSession).toHaveBeenCalledTimes(2)
    expect(mocks.guardAccess).toHaveBeenCalledTimes(2)
    expect(secondBody.fetchedAt).toBe(firstBody.fetchedAt)
    expect(firstBody.cached).toBe(false)
    expect(secondBody.cached).toBe(true)
    expect(secondBody.posCovers).toBe(firstBody.posCovers)
    expect(secondBody.walkIns).toBe(firstBody.walkIns)
  })

  it('?refresh=1 bypasses the cache and updates the stored entry', async () => {
    await GET(request(url))
    await GET(request(url))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)

    await GET(request(`${url}?refresh=1`))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)

    await GET(request(url))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('misses for a different venue or trading day', async () => {
    await GET(request(url))
    await GET(request(`${url}?venueId=B`))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)

    // Next NZ trading day (after 06:00 local on 16 Dec).
    vi.setSystemTime(new Date('2026-12-15T18:30:00Z'))
    await GET(request(url))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(3)
    expect(mocks.fetchCoversReport).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({ from: '2026-12-16', to: '2026-12-16', groupBy: 'day' }),
    )
  })

  it('misses when the stored credential changes and never echoes the token or base URL', async () => {
    const tokenA = 'sdos_CoversDashAAAA'
    const tokenB = 'sdos_CoversDashBBBB'
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenA) }),
    )
    const first = await GET(request(url))
    const firstText = JSON.stringify(await first.json())

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', { swiftPosAuthMode: 'TOKEN', swiftPosAuthToken: encryptSecret(tokenB) }),
    )
    const second = await GET(request(url))
    const secondText = JSON.stringify(await second.json())

    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
    expect(mocks.fetchCoversReport).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ authToken: tokenA }),
      expect.any(Object),
    )
    expect(mocks.fetchCoversReport).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ authToken: tokenB }),
      expect.any(Object),
    )
    for (const text of [firstText, secondText]) {
      expect(text).not.toContain(tokenA)
      expect(text).not.toContain(tokenB)
      expect(text).not.toContain('http://swift-')
    }
  })
})

describe('GET /api/admin/dashboard/covers — shared SwiftPOS source (#423)', () => {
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
    swiftPosTradingDayStart: '07:00',
    swiftPosSalesPullTime: '07:15',
    swiftPosSalesRefreshMinutes: 10,
    swiftPosDocketRefreshSeconds: 15,
  }
  it('reads covers through the shared source and fails closed when its scope is off', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: SOURCE,
      }),
    )
    const ok = await GET(request('/api/admin/dashboard/covers'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).state).toBe('OK')
    expect(mocks.fetchCoversReport).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://swift-source:5080' }),
      expect.any(Object),
    )

    mocks.prisma.venue.findUnique.mockResolvedValue(
      venue('A', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharedSwiftPosVenueId: 'SRC',
        sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
      }),
    )
    const blocked = await GET(request('/api/admin/dashboard/covers'))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).state).toBe('ERROR')
  })
})

describe('GET /api/admin/dashboard/covers location filter (#443)', () => {
  const url = '/api/admin/dashboard/covers'

  it('rejects an invalid location with 422 before any venue or vendor read', async () => {
    const res = await GET(request(`${url}?location=abc`))
    expect(res.status).toBe(422)
    expect((await res.json()).state).toBe('ERROR')
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).not.toHaveBeenCalled()
  })

  it('fans out per selected location, merges cover totals, keeps booked pax venue-wide and caches per location', async () => {
    const loc1 = {
      ...TOTALS,
      adultCovers: 10,
      childCovers: 0,
      covers: 10,
      receipts: 4,
      gross: 200,
      coversPerReceipt: 2.5,
      avgSpendPerCover: 20,
    }
    const loc2 = {
      ...TOTALS,
      adultCovers: 10,
      childCovers: 3,
      covers: 13,
      receipts: 6,
      gross: 260.5,
      coversPerReceipt: 2.17,
      avgSpendPerCover: 20.04,
    }
    mocks.fetchCoversReport.mockImplementation(
      (_connection: unknown, query: { location: number | null }) =>
        Promise.resolve({ ...REPORT, rows: [], totals: query.location === 1 ? loc1 : loc2 }),
    )

    const res = await GET(request(`${url}?location=2&location=1`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.posCovers).toBe(23)
    expect(body.adultCovers).toBe(20)
    expect(body.childCovers).toBe(3)
    expect(body.receipts).toBe(10)
    expect(body.gross).toBe(460.5)
    expect(body.coversPerReceipt).toBe(2.3)
    expect(body.spendPerCover).toBe(20.02)
    // Booked pax is local and venue-wide (unchanged by location filter).
    expect(body.bookedPax).toBe(84)
    expect(body.complete).toBe(true)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
    expect(mocks.fetchCoversReport.mock.calls.map((call) => call[1].location)).toEqual([1, 2])
    expect(mocks.prisma.booking.aggregate).toHaveBeenCalledTimes(1)

    // Per-location cache: the same selection and a subset make no new vendor call.
    await GET(request(`${url}?location=1&location=2`))
    await GET(request(`${url}?location=1`))
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('caps multi-location fan-out at 4 concurrent vendor calls', async () => {
    let inFlight = 0
    let maxInFlight = 0
    mocks.fetchCoversReport.mockImplementation(
      async (_connection: unknown, query: { location: number | null }) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await Promise.resolve()
        inFlight -= 1
        const location = query.location ?? 1
        return {
          ...REPORT,
          rows: [],
          totals: { ...TOTALS, covers: location, receipts: 1, gross: location * 10 },
        }
      },
    )
    const query = Array.from({ length: 6 }, (_, i) => `location=${i + 1}`).join('&')
    const res = await GET(request(`${url}?${query}`))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(6)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(body.appliedLocations).toEqual([1, 2, 3, 4, 5, 6])
    expect(body.posCovers).toBe(21)
  })

  it('marks one failed location call partial and never complete', async () => {
    mocks.fetchCoversReport.mockImplementation(
      (_connection: unknown, query: { location: number | null }) => {
        if (query.location === 2) return Promise.reject(new Error('connection refused'))
        return Promise.resolve({
          ...REPORT,
          rows: [],
          totals: { ...TOTALS, covers: 10, receipts: 4, gross: 200 },
        })
      },
    )
    const res = await GET(request(`${url}?location=1&location=2`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.posCovers).toBe(10)
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.bookedPax).toBe(84)
  })

  it('propagates truncation from any selected location', async () => {
    mocks.fetchCoversReport.mockImplementation(
      (_connection: unknown, query: { location: number | null }) =>
        Promise.resolve({
          ...REPORT,
          rows: [],
          truncated: query.location === 2,
        }),
    )
    const res = await GET(request(`${url}?location=1&location=2`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('OK')
    expect(body.truncated).toBe(true)
    expect(body.complete).toBe(false)
  })

  it('maps an auth failure on any selected location to AUTH_FAILED with no fake totals', async () => {
    mocks.fetchCoversReport.mockImplementation(
      (_connection: unknown, query: { location: number | null }) => {
        if (query.location === 2) {
          return Promise.reject(new SwiftPosHttpError(401, 'Unauthorized', 'AUTH_INVALID'))
        }
        return Promise.resolve(REPORT)
      },
    )
    const res = await GET(request(`${url}?location=1&location=2`))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('AUTH_FAILED')
    expect(body.posCovers).toBeUndefined()
  })
})

describe('GET /api/admin/dashboard/covers ALL VENUES (#494)', () => {
  const url = '/api/admin/dashboard/covers'
  const ALL = { 'admin-active-venue': 'all' }
  const TWO_VENUE_TOTALS = {
    bookedPax: 168,
    posCovers: 46,
    adultCovers: 40,
    childCovers: 6,
    receipts: 20,
    gross: 921,
    coversPerReceipt: 2.3,
    spendPerCover: 20.02,
    walkIns: -122,
    counterOnly: false,
  }
  const ONE_VENUE_TOTALS = {
    bookedPax: 84,
    posCovers: 23,
    adultCovers: 20,
    childCovers: 3,
    receipts: 10,
    gross: 460.5,
    coversPerReceipt: 2.3,
    spendPerCover: 20.02,
    walkIns: -61,
    counterOnly: false,
  }

  it('returns one row per accessible venue and totals summing the successful rows', async () => {
    const res = await GET(request(url, ALL))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body.state).toBe('ALL_VENUES')
    expect(body.generatedAt).toBe('2026-12-15T01:00:00.000Z')
    expect(body.refreshMinutes).toBe(5)
    expect(body.appliedLocations).toEqual([])
    expect(
      body.venues.map((row: { state: string; venueId: string; venueName: string; sharedFrom: string | null }) => [
        row.state,
        row.venueId,
        row.venueName,
        row.sharedFrom,
      ]),
    ).toEqual([
      ['OK', 'A', 'VENUE A', null],
      ['OK', 'B', 'VENUE B', null],
    ])
    expect(body.totals).toEqual(TWO_VENUE_TOTALS)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
    expect(body.truncated).toBe(false)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.booking.aggregate).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.event.aggregate).toHaveBeenCalledTimes(2)
  })

  it('isolates one venue vendor failure into an ERROR row — HTTP 200, partial total over OK venues', async () => {
    mocks.fetchCoversReport.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.reject(new Error('connection refused'))
      }
      return Promise.resolve(REPORT)
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({ state: 'ERROR', venueId: 'B' })
    expect(body.venues[1].error).toContain('connection refused')
    expect(body.partial).toBe(true)
    expect(body.complete).toBe(false)
    expect(body.totals).toEqual(ONE_VENUE_TOTALS)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
  })

  it('maps AUTH_FAILED at one venue to that row only', async () => {
    mocks.fetchCoversReport.mockImplementation((connection: { baseUrl?: string }) => {
      if (connection.baseUrl?.includes('swift-b')) {
        return Promise.reject(new SwiftPosHttpError(401, 'Unauthorized', 'AUTH_INVALID'))
      }
      return Promise.resolve(REPORT)
    })

    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'AUTH_FAILED',
      venueId: 'B',
      error: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
      authFailed: true,
      vendorCode: 'AUTH_INVALID',
    })
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(ONE_VENUE_TOTALS)
  })

  it('does not call the vendor or local reads for a NOT_CONFIGURED venue', async () => {
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      venue('A'),
      venue('B', { swiftPosBaseUrl: null }),
    ])
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({ state: 'NOT_CONFIGURED', venueId: 'B' })
    expect(body.venues[1].error).toContain('SWIFT POS NOT CONNECTED')
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(ONE_VENUE_TOTALS)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.booking.aggregate).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.event.aggregate).toHaveBeenCalledTimes(1)
  })

  it('returns a named NO_ACCESS row and skips reads for a venue without the grant', async () => {
    mocks.canAccessAtVenue.mockImplementation((_session: unknown, venueId: string) =>
      Promise.resolve(venueId === 'A'),
    )
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A' })
    expect(body.venues[1]).toMatchObject({
      state: 'NO_ACCESS',
      venueId: 'B',
      error: 'NO ACCESS',
    })
    expect(body.partial).toBe(true)
    expect(body.totals).toEqual(ONE_VENUE_TOTALS)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(1)
    // The route identity guard + the covers helper's own check both run for venue A only.
    expect(mocks.resolveSwiftPosIdentity).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.booking.aggregate).toHaveBeenCalledTimes(1)
  })

  it('labels and excludes a shared-SwiftPOS receiver row from the combined total', async () => {
    const ORIGIN = {
      id: 'A',
      name: 'VENUE A',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: null,
      swiftPosBaseUrl: 'http://swift-a:5080',
      swiftPosAuthMode: 'NONE',
      swiftPosAuthToken: null,
      swiftPosTokenUpdatedAt: null,
      swiftPosTradingDayStart: '06:00',
      swiftPosSalesPullTime: '06:05',
      swiftPosSalesRefreshMinutes: 5,
      swiftPosDocketRefreshSeconds: 5,
    }
    mocks.prisma.venue.findMany.mockResolvedValueOnce([
      venue('A', {
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: null,
        sharedSwiftPosVenue: null,
      }),
      venue('B', {
        swiftPosBaseUrl: null,
        sharingEnabled: true,
        sharingScopes: { swiftpos: true },
        sharedSwiftPosVenueId: 'A',
        sharedSwiftPosVenue: ORIGIN,
      }),
    ])
    const res = await GET(request(url, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.venues[0]).toMatchObject({ state: 'OK', venueId: 'A', sharedFrom: null })
    expect(body.venues[1]).toMatchObject({
      state: 'OK',
      venueId: 'B',
      sharedFrom: 'VENUE A',
    })
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(2)
    expect(body.totals).toEqual(ONE_VENUE_TOTALS)
    expect(body.partial).toBe(false)
    expect(body.complete).toBe(true)
  })

  it('applies the location filter per venue', async () => {
    const loc1 = {
      ...TOTALS,
      adultCovers: 10,
      childCovers: 0,
      covers: 10,
      receipts: 4,
      gross: 200,
      coversPerReceipt: 2.5,
      avgSpendPerCover: 20,
    }
    const loc2 = {
      ...TOTALS,
      adultCovers: 10,
      childCovers: 3,
      covers: 13,
      receipts: 6,
      gross: 260.5,
      coversPerReceipt: 2.17,
      avgSpendPerCover: 20.04,
    }
    mocks.fetchCoversReport.mockImplementation(
      (_connection: unknown, query: { location: number | null }) =>
        Promise.resolve({ ...REPORT, rows: [], totals: query.location === 1 ? loc1 : loc2 }),
    )
    const res = await GET(request(`${url}?location=2&location=1`, ALL))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.state).toBe('ALL_VENUES')
    expect(body.appliedLocations).toEqual([1, 2])
    expect(body.venues[0].appliedLocations).toEqual([1, 2])
    expect(body.venues[0].posCovers).toBe(23)
    expect(body.venues[1].posCovers).toBe(23)
    expect(body.totals).toEqual(TWO_VENUE_TOTALS)
    expect(mocks.fetchCoversReport).toHaveBeenCalledTimes(4)
  })
})
