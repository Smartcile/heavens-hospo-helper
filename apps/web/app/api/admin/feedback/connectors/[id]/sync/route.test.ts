import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, requireScopedVenueId, syncFeedbackConnector } =
  vi.hoisted(() => ({
    prisma: { feedbackConnector: { findUnique: vi.fn() } },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    requireScopedVenueId: vi.fn(),
    syncFeedbackConnector: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  requireScopedVenueId,
  resolveScopedVenueId: vi.fn(),
  getManagerVenueId: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))
vi.mock('@/lib/feedback-sync.server', () => ({ syncFeedbackConnector }))

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function postReq(body: unknown = { venueId: 'v1' }) {
  return new NextRequest('http://localhost/api/admin/feedback/connectors/c1/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ctx = { params: { id: 'c1' } }

const CONNECTOR = {
  id: 'c1',
  venueId: 'v1',
  source: 'DISHCULT',
  isEnabled: true,
  deletedAt: null,
}

const SUCCESS_RESULT = {
  connectorId: 'c1',
  venueId: 'v1',
  source: 'DISHCULT',
  status: 'SUCCESS',
  fetched: 2,
  created: 1,
  skipped: 1,
  warnings: 0,
  lastAttemptAt: '2026-12-21T20:00:00.000Z',
  lastSyncAt: '2026-12-21T20:00:00.000Z',
  nextAttemptAt: '2026-12-22T11:00:00.000Z',
  consecutiveFailures: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.feedbackConnector.findUnique.mockResolvedValue(CONNECTOR)
  syncFeedbackConnector.mockResolvedValue(SUCCESS_RESULT)
})

describe('POST /api/admin/feedback/connectors/[id]/sync', () => {
  it('requires a session, import grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(postReq(), ctx)).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq(), ctx)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.import')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    expect((await POST(postReq({}), ctx)).status).toBe(400)
    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2' }), ctx)).status).toBe(403)
    expect(syncFeedbackConnector).not.toHaveBeenCalled()
  })

  it('rejects missing, other-venue, unsupported and disabled connectors', async () => {
    prisma.feedbackConnector.findUnique.mockResolvedValue(null)
    expect((await POST(postReq(), ctx)).status).toBe(404)

    prisma.feedbackConnector.findUnique.mockResolvedValue({ ...CONNECTOR, deletedAt: new Date() })
    expect((await POST(postReq(), ctx)).status).toBe(404)

    prisma.feedbackConnector.findUnique.mockResolvedValue({ ...CONNECTOR, venueId: 'v2' })
    expect((await POST(postReq(), ctx)).status).toBe(403)

    prisma.feedbackConnector.findUnique.mockResolvedValue({ ...CONNECTOR, source: 'RESDIARY' })
    expect((await POST(postReq(), ctx)).status).toBe(400)

    prisma.feedbackConnector.findUnique.mockResolvedValue({ ...CONNECTOR, isEnabled: false })
    const disabled = await POST(postReq(), ctx)
    expect(disabled.status).toBe(400)
    expect((await disabled.json()).error).toContain('DISABLED')
    expect(syncFeedbackConnector).not.toHaveBeenCalled()
  })

  it('runs the sync engine with force and returns the result', async () => {
    const res = await POST(postReq(), ctx)
    expect(res.status).toBe(200)
    expect(syncFeedbackConnector).toHaveBeenCalledWith({ connectorId: 'c1', force: true })
    expect(await res.json()).toMatchObject({
      status: 'SUCCESS',
      fetched: 2,
      created: 1,
      skipped: 1,
    })
  })

  it('returns 409 when a sync is already in progress', async () => {
    syncFeedbackConnector.mockResolvedValue({
      ...SUCCESS_RESULT,
      status: 'SKIPPED',
      reason: 'ALREADY IN PROGRESS',
      fetched: 0,
      created: 0,
      skipped: 0,
    })
    const res = await POST(postReq(), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('ALREADY IN PROGRESS')
  })

  it('returns upstream failure details in a 200 result', async () => {
    syncFeedbackConnector.mockResolvedValue({
      ...SUCCESS_RESULT,
      status: 'ERROR',
      errorCode: 'BLOCKED',
      error: 'BLOCKED - SOURCE RETURNED A BOT OR CONSENT PAGE',
      fetched: 0,
      created: 0,
      skipped: 0,
      consecutiveFailures: 1,
    })
    const res = await POST(postReq(), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      status: 'ERROR',
      errorCode: 'BLOCKED',
      error: expect.stringContaining('BLOCKED'),
    })
  })
})
