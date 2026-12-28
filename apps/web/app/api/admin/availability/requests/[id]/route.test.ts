import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { db, getServerSession, guardAccess, getManagerVenueId, applyEditRequest, discardEditRequest, markEditRequestApplied } = vi.hoisted(() => ({
  db: {
    staff: { findUnique: vi.fn(), findFirst: vi.fn() },
    availabilityEditRequest: {
      findUnique: vi.fn(),
    },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  applyEditRequest: vi.fn(),
  discardEditRequest: vi.fn(),
  markEditRequestApplied: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId  }
})
vi.mock('@hospo-ops/db', () => ({ prisma: db }))
vi.mock('@/lib/availability.server', () => ({
  applyEditRequest,
  discardEditRequest,
  markEditRequestApplied,
}))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { id: 'r1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue('v1')
  db.staff.findFirst.mockResolvedValue({ workProfile: 'OPERATIONAL' })
  db.availabilityEditRequest.findUnique.mockResolvedValue({
    id: 'r1',
    venueId: 'v1',
    deletedAt: null,
    status: 'PENDING',
  })
})

describe('POST /api/admin/availability/requests/[id] APPLY', () => {
  it('returns 409 LOCKED with the skipped dates and keeps the request pending', async () => {
    applyEditRequest.mockResolvedValue({ applied: false, reason: 'LOCKED', skipped: ['2026-10-15'], wrote: 0 })

    const res = await POST(req({ action: 'APPLY' }), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'LOCKED — UNLOCK FIRST',
      locked: ['2026-10-15'],
      skipped: ['2026-10-15'],
    })
  })

  it('returns 409 PAST when every target is in the past', async () => {
    applyEditRequest.mockResolvedValue({ applied: false, reason: 'PAST', skipped: ['2026-10-01'], wrote: 0 })

    const res = await POST(req({ action: 'APPLY' }), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'ALL DAYS ARE IN THE PAST — DISCARD THIS REQUEST',
      skipped: ['2026-10-01'],
    })
  })

  it('returns 409 when the request is already resolved', async () => {
    applyEditRequest.mockResolvedValue({ applied: false, reason: 'RESOLVED', skipped: [], wrote: 0 })

    const res = await POST(req({ action: 'APPLY' }), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'REQUEST ALREADY RESOLVED' })
  })

  it('returns success with the written count and skipped days on a partial apply', async () => {
    applyEditRequest.mockResolvedValue({ applied: true, skipped: ['2026-10-15'], wrote: 2 })

    const res = await POST(req({ action: 'APPLY' }), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, skipped: ['2026-10-15'], wrote: 2 })
  })
})

describe('POST /api/admin/availability/requests/[id] admin-only target', () => {
  it('rejects a request for an ADMIN_ONLY profile with a 400 (#421)', async () => {
    db.availabilityEditRequest.findUnique.mockResolvedValue({
      id: 'r1',
      venueId: 'v1',
      staffId: 'adm',
      deletedAt: null,
      status: 'PENDING',
    })
    db.staff.findFirst.mockResolvedValue({ workProfile: 'ADMIN_ONLY' })
    const res = await POST(req({ action: 'APPLY' }), params)
    expect(res.status).toBe(400)
    expect(applyEditRequest).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/availability/requests/[id] DISCARD / MARK_APPLIED', () => {
  it('discards a pending request', async () => {
    discardEditRequest.mockResolvedValue(true)

    const res = await POST(req({ action: 'DISCARD' }), params)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, skipped: [] })
  })

  it('returns 409 when a discard targets an already-resolved request', async () => {
    discardEditRequest.mockResolvedValue(false)

    const res = await POST(req({ action: 'DISCARD' }), params)

    expect(res.status).toBe(409)
  })
})
