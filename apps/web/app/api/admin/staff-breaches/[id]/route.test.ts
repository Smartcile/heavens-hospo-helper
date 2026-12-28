import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  transitionStaffBreach,
  updateStaffBreach,
  softDeleteStaffBreach,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  transitionStaffBreach: vi.fn(),
  updateStaffBreach: vi.fn(),
  softDeleteStaffBreach: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/staff-breach.server', () => ({
  transitionStaffBreach,
  updateStaffBreach,
  softDeleteStaffBreach,
}))

import { DELETE, PATCH } from './route'

const params = { params: { id: 'b1' } }
const req = (body: unknown) => ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)
const delReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  transitionStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1', status: 'RESOLVED' } })
  updateStaffBreach.mockResolvedValue({ ok: true, breach: { id: 'b1' } })
  softDeleteStaffBreach.mockResolvedValue({ ok: true })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('PATCH /api/admin/staff-breaches/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PATCH(req({ action: 'REOPEN' }), params)).status).toBe(401)
  })

  it('guards RESOLVE with the resolve grant and passes the note', async () => {
    const res = await PATCH(req({ action: 'RESOLVE', note: 'TRAINED AND SIGNED OFF' }), params)
    expect(res.status).toBe(200)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staffbreaches.resolve')
    expect(transitionStaffBreach).toHaveBeenCalledWith({
      id: 'b1',
      venueId: 'v1',
      action: 'RESOLVE',
      byId: 'u1',
      note: 'TRAINED AND SIGNED OFF',
    })
    expect(updateStaffBreach).not.toHaveBeenCalled()
  })

  it('guards a field edit with the create grant', async () => {
    const res = await PATCH(
      req({ summary: 'revised', kind: 'SAFETY', severity: 'MINOR', occurredOn: '2026-11-20' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.staffbreaches.create')
    expect(updateStaffBreach).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'b1', venueId: 'v1' }),
    )
  })

  it('does not treat ACK as an admin lifecycle action', async () => {
    updateStaffBreach.mockResolvedValue({ ok: false, status: 400, error: 'CHOOSE A BREACH TYPE' })
    const res = await PATCH(req({ action: 'ACK' }), params)
    // ACK belongs to the subject on their phone; an admin body with action ACK
    // falls through to the field-edit path and is rejected as invalid input.
    expect(transitionStaffBreach).not.toHaveBeenCalled()
    expect(updateStaffBreach).toHaveBeenCalled()
    expect(res.status).toBe(400)
  })

  it('passes a transition 409 through', async () => {
    transitionStaffBreach.mockResolvedValue({ ok: false, status: 409, error: 'THIS BREACH IS ALREADY RESOLVED' })
    const res = await PATCH(req({ action: 'RESOLVE', note: 'x' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'THIS BREACH IS ALREADY RESOLVED' })
  })

  it('passes an unknown-breach 404 through', async () => {
    updateStaffBreach.mockResolvedValue({ ok: false, status: 404, error: 'BREACH NOT FOUND' })
    const res = await PATCH(req({ summary: 'x' }), params)
    expect(res.status).toBe(404)
  })

  it('requires a session venue scope', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PATCH(req({ action: 'REOPEN' }), params)).status).toBe(403)
  })
})

describe('DELETE /api/admin/staff-breaches/[id]', () => {
  it('requires the resolve grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(403)
    expect(softDeleteStaffBreach).not.toHaveBeenCalled()
  })

  it('soft-deletes in the scoped venue', async () => {
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteStaffBreach).toHaveBeenCalledWith({ id: 'b1', venueId: 'v1' })
  })

  it('passes a 404 through', async () => {
    softDeleteStaffBreach.mockResolvedValue({ ok: false, status: 404, error: 'BREACH NOT FOUND' })
    expect((await DELETE(delReq(), params)).status).toBe(404)
  })
})
