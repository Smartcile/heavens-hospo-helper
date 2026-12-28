import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, getAccessibleVenueIds, createRetrainRequests, prisma } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    getAccessibleVenueIds: vi.fn(),
    createRetrainRequests: vi.fn(),
    prisma: { staff: { findUnique: vi.fn(), findFirst: vi.fn() } },
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getAccessibleVenueIds }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/guide-warnings.server', () => ({ createRetrainRequests }))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
  prisma.staff.findFirst.mockResolvedValue({ venueId: 'v1' })
  createRetrainRequests.mockResolvedValue({
    ok: true,
    result: { created: [{ id: 'r1', guideId: 'g1' }], skipped: [] },
  })
})

describe('POST /api/admin/guide-retrain', () => {
  it('requires the assign grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(req({ staffId: 's1', guideIds: ['g1'] }))
    expect(res.status).toBe(403)
    expect(createRetrainRequests).not.toHaveBeenCalled()
  })

  it('rejects a missing staff id', async () => {
    const res = await POST(req({ guideIds: ['g1'] }))
    expect(res.status).toBe(400)
  })

  it('rejects a venue the session cannot access', async () => {
    const res = await POST(req({ staffId: 's1', guideIds: ['g1'], venueId: 'v3' }))
    expect(res.status).toBe(403)
  })

  it('derives the venue from the target person when an admin sends none', async () => {
    const res = await POST(req({ staffId: 's1', guideIds: ['g1'], reason: 'MENU CHANGED' }))
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 's1' }) }),
    )
    expect(createRetrainRequests).toHaveBeenCalledWith({
      venueId: 'v1',
      staffId: 's1',
      guideIds: ['g1'],
      reason: 'MENU CHANGED',
      requestedById: 'u1',
    })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ created: [{ id: 'r1', guideId: 'g1' }] })
  })

  it('pins a manager to their session venue, matching the read route', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await POST(req({ staffId: 's1', guideIds: ['g1'], venueId: 'v2' }))
    expect(createRetrainRequests).toHaveBeenCalledWith(expect.objectContaining({ venueId: 'v1' }))
  })

  it('passes a server-side failure status through', async () => {
    createRetrainRequests.mockResolvedValue({ ok: false, status: 404, error: 'STAFF NOT FOUND' })
    const res = await POST(req({ staffId: 's1', guideIds: ['g1'] }))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'STAFF NOT FOUND' })
  })
})
