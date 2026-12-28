import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  updateFoodSafetyMethod,
  softDeleteFoodSafetyMethod,
  venueTodayKey,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  updateFoodSafetyMethod: vi.fn(),
  softDeleteFoodSafetyMethod: vi.fn(),
  venueTodayKey: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/food-safety-methods.server', () => ({
  updateFoodSafetyMethod,
  softDeleteFoodSafetyMethod,
  venueTodayKey,
}))

import { DELETE, PUT } from './route'

const params = { params: { id: 'm1' } }
const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const putReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  updateFoodSafetyMethod.mockResolvedValue({ ok: true, method: { id: 'm1', name: 'ROAST CHICKEN' } })
  softDeleteFoodSafetyMethod.mockResolvedValue({ ok: true })
  venueTodayKey.mockResolvedValue('2026-12-15')
})

describe('PUT /api/admin/food-safety/methods/[id]', () => {
  it('requires session, edit grant, body and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(putReq({}), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(putReq({}), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.edit')
    guardAccess.mockResolvedValue(null)
    expect((await PUT({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await PUT(putReq({ venueId: 'v2' }), params)).status).toBe(403)
  })

  it('updates using the scoped venue and returns the method', async () => {
    const res = await PUT(putReq({ venueId: 'v1', name: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', menuItemId: 'mi1' }), params)
    expect(res.status).toBe(200)
    expect(updateFoodSafetyMethod).toHaveBeenCalledWith(expect.objectContaining({
      id: 'm1',
      venueId: 'v1',
      today: '2026-12-15',
    }))
    expect(await res.json()).toEqual({ method: { id: 'm1', name: 'ROAST CHICKEN' } })
  })

  it('passes through errors', async () => {
    updateFoodSafetyMethod.mockResolvedValue({ ok: false, status: 404, error: 'METHOD NOT FOUND' })
    expect((await PUT(putReq({ venueId: 'v1' }), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/food-safety/methods/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(req(), params)).status).toBe(403)
  })

  it('soft-deletes the method at the scoped venue', async () => {
    const res = await DELETE(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(softDeleteFoodSafetyMethod).toHaveBeenCalledWith({ id: 'm1', venueId: 'v1' })
    softDeleteFoodSafetyMethod.mockResolvedValue({ ok: false, status: 404, error: 'METHOD NOT FOUND' })
    expect((await DELETE(req(), params)).status).toBe(404)
  })
})
