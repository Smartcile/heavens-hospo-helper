import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
  loadSwiftPosSalesRuns: vi.fn(),
  runVenueSalesPull: vi.fn(),
  backfillVenueSalesPull: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-sales-pull.server', () => ({
  loadSwiftPosSalesRuns: mocks.loadSwiftPosSalesRuns,
  runVenueSalesPull: mocks.runVenueSalesPull,
  backfillVenueSalesPull: mocks.backfillVenueSalesPull,
}))

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(path: string, init?: { method?: string; body?: unknown }, cookies?: Record<string, string>) {
  return {
    method: init?.method ?? 'GET',
    nextUrl: new URL(`http://localhost${path}`),
    json: async () => init?.body,
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
  } as unknown as NextRequest
}

const VENUE = {
  id: 'A',
  timezone: 'Pacific/Auckland',
  swiftPosBaseUrl: 'http://swift-a:5080',
  swiftPosAuthMode: 'NONE',
  swiftPosAuthToken: null,
  swiftPosLastCheck: null,
  swiftPosTradingDayStart: '06:00',
  swiftPosSalesPullTime: '06:05',
}

const RUN_VIEW = {
  id: 'r1',
  venueId: 'A',
  tradingDay: '2026-12-15',
  status: 'COMPLETE',
  attempts: 1,
  startedAt: '2026-12-15T17:05:00.000Z',
  finishedAt: '2026-12-15T17:05:01.000Z',
  durationMs: 95,
  calls: 1,
  complete: true,
  partial: false,
  truncated: false,
  warnings: [],
  error: null,
  triggeredBy: 'MANUAL',
  triggeredById: 'staff-1',
  report: { from: '2026-12-15', to: '2026-12-15', totalQty: 3 },
}

const HISTORY = {
  venueId: 'A',
  tradingDayStart: '06:00',
  salesPullTime: '06:05',
  lastCompletedTradingDay: '2026-12-15',
  pullDue: true,
  lastRun: { ...RUN_VIEW, report: null },
  lastCompletedRun: RUN_VIEW,
  runs: [{ ...RUN_VIEW, report: null }],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  // 06:05 on the 16th in Pacific/Auckland → last completed trading day is the 15th.
  vi.setSystemTime(new Date('2026-12-15T17:05:00Z'))
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.venue.findUnique.mockResolvedValue(VENUE)
  mocks.loadSwiftPosSalesRuns.mockResolvedValue(HISTORY)
  mocks.runVenueSalesPull.mockResolvedValue({
    venueId: 'A',
    status: 'COMPLETE',
    tradingDay: '2026-12-15',
    httpStatus: 200,
    run: RUN_VIEW,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/admin/swiftpos/sales/runs', () => {
  it('requires a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/swiftpos/sales/runs'))).status).toBe(401)
  })

  it('returns 401/403 through the ops.inventory.view guard', async () => {
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(request('/api/admin/swiftpos/sales/runs'))).status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns the recent runs + last-completed-day state', async () => {
    const res = await GET(request('/api/admin/swiftpos/sales/runs?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toEqual(HISTORY)
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledWith(
      'A',
      expect.objectContaining({ venue: VENUE }),
    )
  })

  it('locks a single-venue MANAGER to the active venue cookie, ignoring the requested venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    mocks.prisma.venue.findUnique.mockResolvedValue({ ...VENUE, id: 'B' })
    mocks.loadSwiftPosSalesRuns.mockResolvedValue({ ...HISTORY, venueId: 'B' })

    const res = await GET(
      request('/api/admin/swiftpos/sales/runs?venueId=A', undefined, {
        'admin-active-venue': 'B',
      }),
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'B' } }),
    )
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledWith('B', expect.any(Object))
  })

  it('refuses an admin venue that is not accessible', async () => {
    const res = await GET(request('/api/admin/swiftpos/sales/runs?venueId=C'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('passes a validated from/to range and limit to the run list (#578)', async () => {
    mocks.loadSwiftPosSalesRuns.mockResolvedValue({ ...HISTORY, runs: [] })
    const res = await GET(
      request(
        '/api/admin/swiftpos/sales/runs?venueId=A&from=2026-12-13&to=2026-12-15&limit=100',
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledWith(
      'A',
      expect.objectContaining({
        venue: VENUE,
        from: '2026-12-13',
        to: '2026-12-15',
        limit: 100,
      }),
    )
  })

  it('keeps the default latest-10 request when no range/limit is given', async () => {
    const res = await GET(request('/api/admin/swiftpos/sales/runs?venueId=A'))
    expect(res.status).toBe(200)
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledWith('A', { venue: VENUE })
  })

  it('rejects partial, malformed, reversed ranges and bad limits with 400 before venue read (#578)', async () => {
    const cases: Array<[string, RegExp]> = [
      ['?from=2026-12-13', /FROM AND TO MUST BE PROVIDED TOGETHER/],
      ['?to=2026-12-15', /FROM AND TO MUST BE PROVIDED TOGETHER/],
      ['?from=2026-13-01&to=2026-12-15', /FROM MUST BE A YYYY-MM-DD DATE/],
      ['?from=2026-12-15&to=2026-12-13', /FROM MUST NOT BE AFTER TO/],
      ['?limit=0', /LIMIT MUST BE A WHOLE NUMBER FROM 1 TO 100/],
      ['?limit=101', /LIMIT MUST BE A WHOLE NUMBER FROM 1 TO 100/],
      ['?limit=abc', /LIMIT MUST BE A WHOLE NUMBER FROM 1 TO 100/],
      ['?from=2026-12-13&to=2026-12-15&limit=5&limit=6', /LIMIT MUST BE A SINGLE VALUE/],
    ]
    for (const [query, expected] of cases) {
      const res = await GET(request(`/api/admin/swiftpos/sales/runs${query}`))
      expect(res.status).toBe(400)
      expect(String((await res.json()).error)).toMatch(expected)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.loadSwiftPosSalesRuns).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/sales/runs', () => {
  it('runs a manual retry for the last completed trading day and records who', async () => {
    const res = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ ok: true, tradingDay: '2026-12-15', venueId: 'A' })
    expect(body.lastCompletedRun).toEqual(RUN_VIEW)
    expect(body.lastRun.report).toBeNull()
    expect(mocks.runVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'A',
        tradingDay: '2026-12-15',
        trigger: 'MANUAL',
        actorId: 'staff-1',
      }),
    )
  })

  it('returns 409 ALREADY PULLED when the day is already complete', async () => {
    mocks.runVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      status: 'SKIPPED',
      tradingDay: '2026-12-15',
      httpStatus: 200,
      reason: 'ALREADY PULLED',
      run: null,
    })

    const res = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('ALREADY PULLED')
  })

  it('re-runs a FAILED day and returns the refreshed state', async () => {
    mocks.runVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      status: 'COMPLETE',
      tradingDay: '2026-12-15',
      httpStatus: 200,
      run: RUN_VIEW,
    })

    const res = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.lastCompletedRun).toEqual(RUN_VIEW)
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledTimes(1)
  })

  it('surfaces a failed retry with the vendor status', async () => {
    mocks.runVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      status: 'FAILED',
      tradingDay: '2026-12-15',
      httpStatus: 502,
      error: 'COULD NOT REACH SWIFTDOSNET: refused',
      run: { ...RUN_VIEW, status: 'FAILED', error: 'COULD NOT REACH SWIFTDOSNET: refused' },
    })

    const res = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    const body = await res.json()

    expect(res.status).toBe(502)
    expect(body.error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(body.run.status).toBe('FAILED')
  })

  it('refuses a venue without a SwiftDOSnet URL (no run row)', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue({ ...VENUE, swiftPosBaseUrl: null })
    const res = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    expect(res.status).toBe(400)
    expect(mocks.runVenueSalesPull).not.toHaveBeenCalled()
  })

  it('locks a single-venue MANAGER to their active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    mocks.prisma.venue.findUnique.mockResolvedValue({ ...VENUE, id: 'B' })
    mocks.loadSwiftPosSalesRuns.mockResolvedValue({ ...HISTORY, venueId: 'B' })

    const res = await POST(
      request(
        '/api/admin/swiftpos/sales/runs',
        { method: 'POST', body: { venueId: 'A' } },
        { 'admin-active-venue': 'B' },
      ),
    )

    expect(res.status).toBe(200)
    expect(mocks.runVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'B' }),
    )
  })

  it('backfills a from/to range through the manual backfill and returns the per-day summary + range history (#578)', async () => {
    mocks.backfillVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      from: '2026-11-30',
      to: '2026-12-15',
      days: [{ tradingDay: '2026-11-30', status: 'COMPLETE', run: RUN_VIEW }],
      summary: { total: 16, complete: 16, partial: 0, failed: 0, skipped: 0 },
    })
    mocks.loadSwiftPosSalesRuns.mockResolvedValue({
      ...HISTORY,
      runs: [{ ...RUN_VIEW, report: null }],
    })

    const res = await POST(
      request('/api/admin/swiftpos/sales/runs', {
        method: 'POST',
        body: { venueId: 'A', from: '2026-11-30', to: '2026-12-15' },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      venueId: 'A',
      from: '2026-11-30',
      to: '2026-12-15',
      summary: { total: 16, complete: 16, partial: 0, failed: 0, skipped: 0 },
      days: [{ tradingDay: '2026-11-30', status: 'COMPLETE' }],
      runs: [{ tradingDay: '2026-12-15' }],
    })
    expect(mocks.backfillVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'A',
        from: '2026-11-30',
        to: '2026-12-15',
        actorId: 'staff-1',
        venue: VENUE,
      }),
    )
    expect(mocks.runVenueSalesPull).not.toHaveBeenCalled()
    expect(mocks.loadSwiftPosSalesRuns).toHaveBeenCalledWith(
      'A',
      expect.objectContaining({
        venue: VENUE,
        from: '2026-11-30',
        to: '2026-12-15',
        limit: 100,
      }),
    )
  })

  it('rejects partial, malformed, reversed and over-cap backfill ranges with 400 before any venue read (#578)', async () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ from: '2026-11-30' }, /FROM AND TO MUST BE PROVIDED TOGETHER/],
      [{ to: '2026-12-15' }, /FROM AND TO MUST BE PROVIDED TOGETHER/],
      [{ from: '2026-12-15', to: '2026-11-30' }, /FROM MUST NOT BE AFTER TO/],
      [{ from: '2026-11-01', to: '2026-12-02' }, /DATE RANGE TOO WIDE — 32 DAYS \(MAX 31\)/],
      [{ from: '2026-13-01', to: '2026-12-15' }, /FROM MUST BE A YYYY-MM-DD DATE/],
      [{ from: 20261201, to: '2026-12-15' }, /FROM MUST BE A YYYY-MM-DD DATE/],
    ]
    for (const [body, expected] of cases) {
      const res = await POST(
        request('/api/admin/swiftpos/sales/runs', { method: 'POST', body }),
      )
      expect(res.status).toBe(400)
      expect(String((await res.json()).error)).toMatch(expected)
    }
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.backfillVenueSalesPull).not.toHaveBeenCalled()
    expect(mocks.runVenueSalesPull).not.toHaveBeenCalled()
  })

  it('refuses to backfill the in-progress trading day or a future date (#578)', async () => {
    const cases: Array<[string, string]> = [
      // 06:05 local on 16 Dec: current trading day is 2026-12-16, last completed is 2026-12-15.
      ['2026-12-15', '2026-12-16'],
      ['2026-12-16', '2026-12-16'],
      ['2026-12-17', '2027-01-15'],
    ]
    for (const [from, to] of cases) {
      const res = await POST(
        request('/api/admin/swiftpos/sales/runs', {
          method: 'POST',
          body: { venueId: 'A', from, to },
        }),
      )
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('TO MUST NOT BE AFTER 2026-12-15')
    }
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledTimes(cases.length)
    expect(mocks.backfillVenueSalesPull).not.toHaveBeenCalled()
    expect(mocks.runVenueSalesPull).not.toHaveBeenCalled()
  })

  it('bounds the backfill end date with the venue trading-day start, accepting the last completed day (#578)', async () => {
    // 05:30 local on 16 Dec (NZDT) is still the 15 Dec trading day → last completed is 14 Dec.
    vi.setSystemTime(new Date('2026-12-15T16:30:00Z'))

    const rejected = await POST(
      request('/api/admin/swiftpos/sales/runs', {
        method: 'POST',
        body: { venueId: 'A', from: '2026-12-13', to: '2026-12-15' },
      }),
    )
    expect(rejected.status).toBe(400)
    expect((await rejected.json()).error).toBe('TO MUST NOT BE AFTER 2026-12-14')
    expect(mocks.backfillVenueSalesPull).not.toHaveBeenCalled()

    mocks.backfillVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      from: '2026-12-13',
      to: '2026-12-14',
      days: [],
      summary: { total: 2, complete: 0, partial: 0, failed: 0, skipped: 2 },
    })
    const accepted = await POST(
      request('/api/admin/swiftpos/sales/runs', {
        method: 'POST',
        body: { venueId: 'A', from: '2026-12-13', to: '2026-12-14' },
      }),
    )
    expect(accepted.status).toBe(200)
    expect(mocks.backfillVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'A', from: '2026-12-13', to: '2026-12-14' }),
    )
  })

  it('locks a single-venue MANAGER to their active venue for a range backfill', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    mocks.prisma.venue.findUnique.mockResolvedValue({ ...VENUE, id: 'B' })
    mocks.loadSwiftPosSalesRuns.mockResolvedValue({ ...HISTORY, venueId: 'B' })
    mocks.backfillVenueSalesPull.mockResolvedValue({
      venueId: 'B',
      from: '2026-12-01',
      to: '2026-12-02',
      days: [],
      summary: { total: 2, complete: 0, partial: 0, failed: 0, skipped: 2 },
    })

    const res = await POST(
      request(
        '/api/admin/swiftpos/sales/runs',
        {
          method: 'POST',
          body: { venueId: 'A', from: '2026-12-01', to: '2026-12-02' },
        },
        { 'admin-active-venue': 'B' },
      ),
    )

    expect(res.status).toBe(200)
    expect(mocks.backfillVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'B' }),
    )
  })
})

describe('sales runs — shared SwiftPOS source (#423)', () => {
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
  it('GET fails closed when the shared source is not sharing SWIFTPOS, and POST records the failure through the pull', async () => {
    const shared = {
      ...VENUE,
      swiftPosBaseUrl: null,
      sharingEnabled: true,
      sharingScopes: { swiftpos: true },
      sharedSwiftPosVenueId: 'SRC',
      sharedSwiftPosVenue: { ...SOURCE, sharingScopes: null },
    }
    mocks.prisma.venue.findUnique.mockResolvedValue(shared)
    const get = await GET(request('/api/admin/swiftpos/sales/runs?venueId=A'))
    expect(get.status).toBe(409)

    mocks.runVenueSalesPull.mockResolvedValue({
      venueId: 'A',
      status: 'FAILED',
      tradingDay: '2026-12-15',
      httpStatus: 409,
      error: 'SOURCE VENUE IS NOT SHARING SWIFTPOS — ASK THAT VENUE TO ENABLE THE SWIFTPOS SCOPE',
      run: RUN_VIEW,
    })
    const post = await POST(request('/api/admin/swiftpos/sales/runs', { method: 'POST', body: {} }))
    expect(mocks.runVenueSalesPull).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'A', venue: shared }),
    )
    expect(post.status).toBe(409)
  })
})
