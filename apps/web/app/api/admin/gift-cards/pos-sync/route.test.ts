import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  loadGiftCardPosSyncStatus: vi.fn(),
  previewGiftCardPosSync: vi.fn(),
  applyGiftCardPosSync: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-card-pos-sync.server', () => ({
  loadGiftCardPosSyncStatus: mocks.loadGiftCardPosSyncStatus,
  previewGiftCardPosSync: mocks.previewGiftCardPosSync,
  applyGiftCardPosSync: mocks.applyGiftCardPosSync,
}))

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
      name: 'BEA',
      email: 'bea@example.com',
    },
  }
}

function getReq(path: string) {
  return new NextRequest(`http://localhost${path}`, { method: 'GET' })
}

function postReq(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const RUN = {
  id: 'run-1',
  venueId: 'v1',
  trigger: 'MANUAL',
  status: 'COMPLETE',
  fetchedRows: 1,
  eventsTotal: 1,
  applied: 1,
  skipped: 0,
  conflicts: 0,
  unmapped: 0,
  pages: 1,
  calls: 2,
  windowFrom: '2026-09-22T11:00:00.000Z',
  windowTo: '2026-12-22T00:00:00.000Z',
  purchaseCursorBefore: null,
  purchaseCursorAfter: '100',
  redemptionCursorBefore: null,
  redemptionCursorAfter: null,
  error: null,
  triggeredById: 'staff-1',
  triggeredByName: 'BEA',
  summary: null,
  durationMs: 100,
  startedAt: '2026-12-22T00:00:00.000Z',
  finishedAt: '2026-12-22T00:00:00.100Z',
}

const PREVIEW = {
  state: 'OK',
  venueId: 'v1',
  venueName: 'VENUE V1',
  generatedAt: '2026-12-22T00:00:00.000Z',
  windowFrom: '2026-09-22T11:00:00.000Z',
  windowTo: '2026-12-22T00:00:00.000Z',
  fetch: {
    fetchedRows: 1,
    eventsTotal: 1,
    duplicates: 0,
    applied: 1,
    skipped: 0,
    conflicts: 0,
    unmapped: 0,
    pages: 1,
    calls: 2,
    pageCapReached: false,
  },
  unmapped: [],
  drift: [],
  warnings: [],
  sample: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.loadGiftCardPosSyncStatus.mockResolvedValue({
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'READY',
    stateMessage: null,
  })
  mocks.previewGiftCardPosSync.mockResolvedValue({ ok: true, preview: PREVIEW })
  mocks.applyGiftCardPosSync.mockResolvedValue({ ok: true, run: RUN })
})

describe('GET /api/admin/gift-cards/pos-sync (#595)', () => {
  it('requires a session, performance.giftcards.view and an accessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('/api/admin/gift-cards/pos-sync'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(getReq('/api/admin/gift-cards/pos-sync'))).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.loadGiftCardPosSyncStatus).not.toHaveBeenCalled()

    mocks.guardAccess.mockResolvedValue(null)
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v3']))
    const denied = await GET(getReq('/api/admin/gift-cards/pos-sync?venueId=v2'))
    expect(denied.status).toBe(403)
    expect(mocks.loadGiftCardPosSyncStatus).not.toHaveBeenCalled()
  })

  it('returns the persisted status payload with no-store and a 404 for an unknown venue', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/pos-sync?venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.loadGiftCardPosSyncStatus).toHaveBeenCalledWith('v1')
    expect(body).toMatchObject({ venueId: 'v1', state: 'READY' })

    mocks.loadGiftCardPosSyncStatus.mockResolvedValue(null)
    const missing = await GET(getReq('/api/admin/gift-cards/pos-sync'))
    expect(missing.status).toBe(404)
  })

  it('never echoes internal errors', async () => {
    mocks.loadGiftCardPosSyncStatus.mockRejectedValue(
      new Error('postgres://user:secret@host/db failed'),
    )
    const res = await GET(getReq('/api/admin/gift-cards/pos-sync'))
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.error).toBe('COULD NOT LOAD GIFT-CARD ACTIVITY STATUS')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})

describe('POST /api/admin/gift-cards/pos-sync (#595)', () => {
  it('validates the mode before touching guards, venues or the vendor', async () => {
    const res = await POST(postReq('/api/admin/gift-cards/pos-sync', { mode: 'RUN' }))
    expect(res.status).toBe(400)
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.previewGiftCardPosSync).not.toHaveBeenCalled()
    expect(mocks.applyGiftCardPosSync).not.toHaveBeenCalled()
  })

  it('requires .view for PREVIEW and .redeem for APPLY', async () => {
    await POST(postReq('/api/admin/gift-cards/pos-sync?venueId=v1', { mode: 'PREVIEW' }))
    expect(mocks.guardAccess).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    await POST(postReq('/api/admin/gift-cards/pos-sync?venueId=v1', { mode: 'APPLY' }))
    expect(mocks.guardAccess).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.redeem',
    )

    mocks.applyGiftCardPosSync.mockClear()
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await POST(postReq('/api/admin/gift-cards/pos-sync?venueId=v1', { mode: 'APPLY' }))
    expect(denied.status).toBe(403)
    expect(mocks.applyGiftCardPosSync).not.toHaveBeenCalled()
  })

  it('venue-locks single-venue managers and rejects another venue before calling the engine', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await POST(postReq('/api/admin/gift-cards/pos-sync', { mode: 'APPLY', venueId: 'v2' }))
    expect(res.status).toBe(403)
    expect(mocks.applyGiftCardPosSync).not.toHaveBeenCalled()
  })

  it('runs the read-only preview and returns its counts', async () => {
    const res = await POST(postReq('/api/admin/gift-cards/pos-sync', { mode: 'PREVIEW', venueId: 'v1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.previewGiftCardPosSync).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', actor: 'BEA' }),
    )
    expect(mocks.applyGiftCardPosSync).not.toHaveBeenCalled()
    expect(body).toEqual({ success: true, mode: 'PREVIEW', preview: PREVIEW })
  })

  it('applies and returns the run view', async () => {
    const res = await POST(postReq('/api/admin/gift-cards/pos-sync?venueId=v1', { mode: 'APPLY' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.applyGiftCardPosSync).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        trigger: 'MANUAL',
        actorId: 'staff-1',
        actorName: 'BEA',
      }),
    )
    expect(body).toEqual({ success: true, mode: 'APPLY', run: RUN })
  })

  it('maps busy/disabled/404-build failures honestly', async () => {
    mocks.applyGiftCardPosSync.mockResolvedValue({
      ok: false,
      status: 409,
      state: 'BUSY',
      error: 'GIFT-CARD ACTIVITY SYNC IS ALREADY RUNNING',
    })
    const busy = await POST(postReq('/api/admin/gift-cards/pos-sync', { mode: 'APPLY', venueId: 'v1' }))
    expect(busy.status).toBe(409)
    expect(await busy.json()).toMatchObject({
      state: 'BUSY',
      error: 'GIFT-CARD ACTIVITY SYNC IS ALREADY RUNNING',
    })

    mocks.applyGiftCardPosSync.mockResolvedValue({
      ok: false,
      status: 404,
      state: 'NOT_AVAILABLE',
      error:
        'SWIFT POS GIFT-CARD ACTIVITY IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — BUILD main+abc1234 — UPDATE SWIFTDOSNET',
      build: 'main+abc1234',
      run: RUN,
    })
    const missing = await POST(
      postReq('/api/admin/gift-cards/pos-sync', { mode: 'APPLY', venueId: 'v1' }),
    )
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({
      state: 'NOT_AVAILABLE',
      build: 'main+abc1234',
      run: RUN,
    })
  })
})
