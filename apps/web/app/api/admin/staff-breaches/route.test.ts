import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listStaffBreaches,
  createStaffBreach,
  staffBreachPickers,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listStaffBreaches: vi.fn(),
  createStaffBreach: vi.fn(),
  staffBreachPickers: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/staff-breach.server', () => ({
  listStaffBreaches,
  createStaffBreach,
  staffBreachPickers,
}))

import { GET, POST } from './route'

const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listStaffBreaches.mockResolvedValue([])
  createStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' }, duplicate: false })
  staffBreachPickers.mockResolvedValue({
    staffOptions: [{ id: 's1', name: 'JANE DOE' }],
    guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/staff-breaches', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(listStaffBreaches).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot scope to', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq())).status).toBe(403)
  })

  it('returns rows, pickers and the action flags for the scoped venue', async () => {
    const res = await GET(getReq('status=open&kind=safety&severity=SERIOUS&staffId=s1'))
    expect(res.status).toBe(200)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      null,
    )
    expect(listStaffBreaches).toHaveBeenCalledWith('v1', {
      status: 'OPEN',
      kind: 'SAFETY',
      severity: 'SERIOUS',
      staffId: 's1',
    })
    expect(await res.json()).toEqual({
      items: [],
      staffOptions: [{ id: 's1', name: 'JANE DOE' }],
      guideOptions: [{ id: 'g1', title: 'SAFE FRYER USE' }],
      canCreate: true,
      canResolve: true,
      timezone: 'Pacific/Auckland',
    })
    // The session person is never offered as a subject.
    expect(staffBreachPickers).toHaveBeenCalledWith('v1', { excludeStaffId: 'u1' })
  })

  it('hides the correction-guide picker from a view-only manager', async () => {
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key !== 'team.staffbreaches.create',
    )
    const data = await (await GET(getReq())).json()
    expect(data.canCreate).toBe(false)
    expect(data.guideOptions).toEqual([])
    expect(data.staffOptions).toHaveLength(1)
  })
})

describe('POST /api/admin/staff-breaches', () => {
  it('requires the create grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ staffId: 's1' }))
    expect(res.status).toBe(403)
    expect(createStaffBreach).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    const res = await POST({ json: async () => null } as unknown as NextRequest)
    expect(res.status).toBe(400)
  })

  it('stamps source ADMIN and the session reporter', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        staffId: 's1',
        kind: 'SAFETY',
        severity: 'MINOR',
        occurredOn: '2026-11-20',
        summary: 'NO GLOVES',
        source: 'WORKER',
        reportedById: 'someone',
      }),
    )
    expect(res.status).toBe(201)
    expect(createStaffBreach).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        reportedById: 'u1',
        source: 'ADMIN',
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
  })

  it('returns the duplicate warning flag', async () => {
    createStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' }, duplicate: true })
    const data = await (await POST(postReq({ staffId: 's1' }))).json()
    expect(data.duplicate).toBe(true)
  })

  it('passes a server-side failure through', async () => {
    createStaffBreach.mockResolvedValue({ ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' })
    const res = await POST(postReq({ staffId: 's9' }))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'STAFF NOT FOUND AT THIS VENUE' })
  })
})
