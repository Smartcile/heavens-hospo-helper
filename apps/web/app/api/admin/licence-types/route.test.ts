import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, canAccess, resolveScopedVenueId, listLicenceTypes, createLicenceType } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    canAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    listLicenceTypes: vi.fn(),
    createLicenceType: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/licences.server', () => ({ listLicenceTypes, createLicenceType }))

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
  listLicenceTypes.mockResolvedValue([{ id: 't1', name: 'LCQ' }])
  createLicenceType.mockResolvedValue({ ok: true, type: { id: 't2', name: 'FIRST AID' } })
})

describe('GET /api/admin/licence-types', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(listLicenceTypes).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot scope to', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns the catalogue + the edit flag', async () => {
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    expect(await res.json()).toEqual({
      items: [{ id: 't1', name: 'LCQ' }],
      canEdit: true,
    })
  })
})

describe('POST /api/admin/licence-types', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ name: 'LCQ' }))
    expect(res.status).toBe(403)
    expect(createLicenceType).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    const res = await POST({ json: async () => null } as unknown as NextRequest)
    expect(res.status).toBe(400)
  })

  it('passes the scoped venue and the body through', async () => {
    const res = await POST(postReq({ venueId: 'v1', name: 'first aid', category: 'OTHER' }))
    expect(res.status).toBe(201)
    expect(createLicenceType).toHaveBeenCalledWith({
      venueId: 'v1',
      input: expect.objectContaining({ name: 'first aid', category: 'OTHER' }),
    })
  })

  it('passes a server-side failure through', async () => {
    createLicenceType.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'A LICENCE TYPE WITH THIS NAME ALREADY EXISTS',
    })
    const res = await POST(postReq({ name: 'LCQ' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'A LICENCE TYPE WITH THIS NAME ALREADY EXISTS' })
  })
})
