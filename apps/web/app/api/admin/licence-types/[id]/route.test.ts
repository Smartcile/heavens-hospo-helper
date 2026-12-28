import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, updateLicenceType, deleteLicenceType } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    updateLicenceType: vi.fn(),
    deleteLicenceType: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/licences.server', () => ({ updateLicenceType, deleteLicenceType }))

import { DELETE, PUT } from './route'

const params = { params: { id: 't1' } }
const req = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)
const delReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  updateLicenceType.mockResolvedValue({ ok: true, type: { id: 't1' } })
  deleteLicenceType.mockResolvedValue({ ok: true })
})

describe('PUT /api/admin/licence-types/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(req({ name: 'LCQ' }), params)).status).toBe(401)
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await PUT(req({ name: 'LCQ' }), params)).status).toBe(403)
    expect(updateLicenceType).not.toHaveBeenCalled()
  })

  it('writes against the scoped venue', async () => {
    const res = await PUT(req({ venueId: 'v1', name: 'LCQ', reminderDays: 60 }), params)
    expect(res.status).toBe(200)
    expect(updateLicenceType).toHaveBeenCalledWith({
      id: 't1',
      venueId: 'v1',
      input: expect.objectContaining({ name: 'LCQ', reminderDays: 60 }),
    })
  })

  it('passes a 404 through', async () => {
    updateLicenceType.mockResolvedValue({ ok: false, status: 404, error: 'LICENCE TYPE NOT FOUND' })
    expect((await PUT(req({ name: 'LCQ' }), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/licence-types/[id]', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(delReq('venueId=v1'), params)).status).toBe(403)
    expect(deleteLicenceType).not.toHaveBeenCalled()
  })

  it('409s while live licences reference the type', async () => {
    deleteLicenceType.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'IN USE — 2 LIVE LICENCES USE THIS TYPE',
    })
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('IN USE')
  })

  it('soft-deletes an unused type', async () => {
    const res = await DELETE(delReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(deleteLicenceType).toHaveBeenCalledWith({ id: 't1', venueId: 'v1' })
  })
})
