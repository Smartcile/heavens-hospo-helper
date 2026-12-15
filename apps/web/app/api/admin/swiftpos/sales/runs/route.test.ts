import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
  loadSwiftPosSalesRuns: vi.fn(),
  runVenueSalesPull: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-sales-pull.server', () => ({
  loadSwiftPosSalesRuns: mocks.loadSwiftPosSalesRuns,
  runVenueSalesPull: mocks.runVenueSalesPull,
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

  it('locks a MANAGER to the active venue cookie, ignoring the requested venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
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

  it('locks a MANAGER to their active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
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
