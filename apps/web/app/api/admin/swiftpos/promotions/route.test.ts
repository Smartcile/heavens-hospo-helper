import { mockStaffWithAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/admin/swiftpos/promotions/route'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  loadVenuePromotionState: vi.fn(),
  syncVenuePromotions: vi.fn(),
  resolveSwiftPosVenue: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-promotions.server', () => ({
  loadVenuePromotionState: mocks.loadVenuePromotionState,
  syncVenuePromotions: mocks.syncVenuePromotions,
}))
vi.mock('@/lib/swiftpos-source.server', () => ({
  SWIFTPOS_CONSUMER_SELECT: {},
  resolveSwiftPosVenue: mocks.resolveSwiftPosVenue,
}))

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
}

function request(
  path: string,
  opts?: { method?: string; body?: unknown; cookies?: Record<string, string> },
): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

const EMPTY_COUNTS = {
  PROMOTION: 0,
  HAPPY_HOUR: 0,
  DISCOUNT: 0,
  MIX_MATCH: 0,
  COMBO: 0,
  PRICE_LEVEL: 0,
}

const STATE_VIEW = {
  definitions: [
    {
      id: 'row-25',
      section: 'PROMOTION',
      externalId: '25',
      name: 'Cocktail Happy Hour',
      kind: '1',
      active: true,
      startsOn: '1970-01-01T00:00:00',
      endsOn: '2050-12-31T00:00:00',
      daysOfWeek: 127,
      startTime: '15:00:00',
      endTime: '23:59:59',
      locations: '1',
      priceLevels: null,
      familyId: null,
      detail: { items: [{ inventoryCode: 'APEROL' }] },
      lastSyncedAt: '2026-12-30T00:00:00.000Z',
      lifecycle: 'ACTIVE',
    },
  ],
  counts: { ...EMPTY_COUNTS, PROMOTION: 1 },
  syncState: {
    lastAttemptAt: '2026-12-30T00:00:00.000Z',
    lastSuccessAt: '2026-12-30T00:00:00.000Z',
    lastStatus: 'OK',
    lastError: null,
    lastTrigger: 'MANUAL',
    definitionCount: 1,
    sectionCounts: { ...EMPTY_COUNTS, PROMOTION: 1 },
    running: false,
  },
}

function syncResult(state: 'OK' | 'NOT_AVAILABLE' | 'AUTH_FAILED' | 'FAILED' | 'BUSY') {
  return {
    state,
    error: state === 'OK' ? null : `ERROR ${state}`,
    authFailed: state === 'AUTH_FAILED',
    counts: state === 'OK' ? { create: 1, update: 0, unchanged: 0, deactivate: 0, total: 1 } : null,
    sectionCounts: state === 'OK' ? { ...EMPTY_COUNTS, PROMOTION: 1 } : null,
    truncated: false,
    syncState: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.venue.findUnique.mockResolvedValue({
    id: 'A',
    name: 'VENUE A',
    timezone: 'Pacific/Auckland',
  })
  mocks.resolveSwiftPosVenue.mockResolvedValue({
    ok: true,
    context: {
      connection: { baseUrl: 'http://swift-a:5080', authMode: 'NONE', authToken: null },
      baseUrl: 'http://swift-a:5080',
    },
  })
  mocks.loadVenuePromotionState.mockResolvedValue(STATE_VIEW)
  mocks.syncVenuePromotions.mockResolvedValue(syncResult('OK'))
})

describe('GET /api/admin/swiftpos/promotions', () => {
  it('returns local definitions + sync state without calling SwiftDOSnet', async () => {
    const res = await GET(request('/api/admin/swiftpos/promotions?venueId=A'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.venueId).toBe('A')
    expect(body.canEdit).toBe(true)
    expect(body.connected).toBe(true)
    expect(body.sourceError).toBeNull()
    expect(body.definitions).toEqual(STATE_VIEW.definitions)
    expect(body.syncState).toEqual(STATE_VIEW.syncState)
    expect(body.sections.PROMOTION).toBe('PROMOTIONS')
    expect(mocks.loadVenuePromotionState).toHaveBeenCalledWith({
      venueId: 'A',
      timezone: 'Pacific/Auckland',
    })
  })

  it('uses the active venue for a restricted manager and not the requested one', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await GET(
      request('/api/admin/swiftpos/promotions?venueId=B', {
        cookies: { 'admin-active-venue': 'B' },
      }),
    )
    expect(res.status).toBe(200)
    expect((await res.json()).venueId).toBe('B')
    expect(mocks.loadVenuePromotionState).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'B' }),
    )
  })

  it('marks a view-only manager canEdit=false', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const res = await GET(request('/api/admin/swiftpos/promotions?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(false)
    expect(body.definitions).toHaveLength(1)
  })

  it('reports NOT CONNECTED locally without failing the local read', async () => {
    mocks.resolveSwiftPosVenue.mockResolvedValue({
      ok: true,
      context: { connection: null, baseUrl: null },
    })
    const res = await GET(request('/api/admin/swiftpos/promotions?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.connected).toBe(false)
    expect(body.sourceError).toContain('SWIFTPOS NOT CONNECTED')
    expect(body.definitions).toHaveLength(1)
  })

  it('refuses an inaccessible venue, a missing view grant and a missing session', async () => {
    const denied = await GET(request('/api/admin/swiftpos/promotions?venueId=C'))
    expect(denied.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
    expect(mocks.loadVenuePromotionState).not.toHaveBeenCalled()

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess([]))
    const noPerm = await GET(request('/api/admin/swiftpos/promotions?venueId=A'))
    expect(noPerm.status).toBe(403)

    mocks.getServerSession.mockResolvedValue(null)
    const unauth = await GET(request('/api/admin/swiftpos/promotions'))
    expect(unauth.status).toBe(401)
  })

  it('returns 404 when the venue row is missing', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('/api/admin/swiftpos/promotions?venueId=A'))
    expect(res.status).toBe(404)
    expect(mocks.loadVenuePromotionState).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/promotions', () => {
  it('runs a manual sync and returns the OK state', async () => {
    const res = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.state).toBe('OK')
    expect(body.counts).toMatchObject({ create: 1, total: 1 })
    expect(mocks.syncVenuePromotions).toHaveBeenCalledWith({ venueId: 'A', trigger: 'MANUAL' })
  })

  it('maps expected sync states to honest HTTP states', async () => {
    mocks.syncVenuePromotions.mockResolvedValueOnce(syncResult('NOT_AVAILABLE'))
    const notAvailable = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(notAvailable.status).toBe(200)
    expect(await notAvailable.json()).toMatchObject({ ok: false, state: 'NOT_AVAILABLE' })

    mocks.syncVenuePromotions.mockResolvedValueOnce(syncResult('AUTH_FAILED'))
    const authFailed = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(authFailed.status).toBe(502)
    expect(await authFailed.json()).toMatchObject({
      ok: false,
      state: 'AUTH_FAILED',
      authFailed: true,
    })

    mocks.syncVenuePromotions.mockResolvedValueOnce(syncResult('BUSY'))
    const busy = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(busy.status).toBe(409)
    expect(await busy.json()).toMatchObject({ ok: false, state: 'BUSY' })

    mocks.syncVenuePromotions.mockResolvedValueOnce(syncResult('FAILED'))
    const failed = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(failed.status).toBe(502)
    expect(await failed.json()).toMatchObject({ ok: false, state: 'FAILED' })
  })

  it('requires the edit grant (view-only cannot trigger a sync)', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const res = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(res.status).toBe(403)
    expect(mocks.syncVenuePromotions).not.toHaveBeenCalled()
  })

  it('locks a single-venue manager to their venue and refuses a different requested venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    const wrongVenue = await POST(
      request('/api/admin/swiftpos/promotions', {
        method: 'POST',
        body: { venueId: 'B' },
        cookies: { 'admin-active-venue': 'A' },
      }),
    )
    expect(wrongVenue.status).toBe(403)
    expect(mocks.syncVenuePromotions).not.toHaveBeenCalled()

    const own = await POST(
      request('/api/admin/swiftpos/promotions', {
        method: 'POST',
        body: {},
        cookies: { 'admin-active-venue': 'A' },
      }),
    )
    expect(own.status).toBe(200)
    expect(mocks.syncVenuePromotions).toHaveBeenCalledWith({ venueId: 'A', trigger: 'MANUAL' })
  })

  it('refuses ALL VENUES without a venue (strict mutation gate) and malformed bodies', async () => {
    const noVenue = await POST(
      request('/api/admin/swiftpos/promotions', {
        method: 'POST',
        body: {},
        cookies: { 'admin-active-venue': 'all' },
      }),
    )
    expect(noVenue.status).toBe(400)
    expect((await noVenue.json()).code).toBe('VENUE_REQUIRED')

    const bad = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: 'no' }),
    )
    expect(bad.status).toBe(400)
    expect(mocks.syncVenuePromotions).not.toHaveBeenCalled()
  })

  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(
      request('/api/admin/swiftpos/promotions', { method: 'POST', body: { venueId: 'A' } }),
    )
    expect(res.status).toBe(401)
  })
})
