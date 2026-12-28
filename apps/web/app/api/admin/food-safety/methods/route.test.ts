import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listFoodSafetyMethods,
  createFoodSafetyMethod,
  venueTodayKey,
  loadFoodSafetyRecordOptions,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listFoodSafetyMethods: vi.fn(),
  createFoodSafetyMethod: vi.fn(),
  venueTodayKey: vi.fn(),
  loadFoodSafetyRecordOptions: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/food-safety-records.server', () => ({ loadFoodSafetyRecordOptions }))
vi.mock('@/lib/food-safety-methods.server', () => ({
  listFoodSafetyMethods,
  createFoodSafetyMethod,
  venueTodayKey,
}))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const OPTIONS = { suppliers: [], staff: [], menuItems: [], inventoryItems: [], methods: [] }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listFoodSafetyMethods.mockResolvedValue([{ id: 'm1', name: 'ROAST CHICKEN', proof: { label: '3/3' } }])
  createFoodSafetyMethod.mockResolvedValue({ ok: true, method: { id: 'm2', name: 'METHOD' } })
  venueTodayKey.mockResolvedValue('2026-12-15')
  loadFoodSafetyRecordOptions.mockResolvedValue(OPTIONS)
})

describe('GET /api/admin/food-safety/methods', () => {
  it('requires session/view grant/venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq())).status).toBe(403)
  })

  it('returns methods with proof state, options and canEdit', async () => {
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(listFoodSafetyMethods).toHaveBeenCalledWith({ venueId: 'v1', today: '2026-12-15' })
    expect(await res.json()).toEqual({
      methods: [{ id: 'm1', name: 'ROAST CHICKEN', proof: { label: '3/3' } }],
      options: OPTIONS,
      today: '2026-12-15',
      canEdit: true,
    })
  })
})

describe('POST /api/admin/food-safety/methods', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ name: 'X', methodType: 'CUSTOM' }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.edit')
  })

  it('rejects invalid body and out-of-scope venue', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v2' }))).status).toBe(403)
  })

  it('creates a method at the scoped venue with today', async () => {
    const res = await POST(postReq({ venueId: 'v1', name: 'ROAST CHICKEN', methodType: 'COOK_POULTRY_MINCE_LIVER', menuItemId: 'mi1' }))
    expect(res.status).toBe(201)
    expect(createFoodSafetyMethod).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 'v1',
      today: '2026-12-15',
      input: expect.objectContaining({ name: 'ROAST CHICKEN', menuItemId: 'mi1' }),
    }))
    expect(await res.json()).toEqual({ method: { id: 'm2', name: 'METHOD' } })
  })

  it('passes through validation and venue-check errors', async () => {
    createFoodSafetyMethod.mockResolvedValue({ ok: false, status: 400, error: 'MENU ITEM NOT FOUND IN THIS VENUE' })
    const res = await POST(postReq({ venueId: 'v1', name: 'X', methodType: 'CUSTOM', menuItemId: 'bad' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('MENU ITEM NOT FOUND IN THIS VENUE')
  })
})
