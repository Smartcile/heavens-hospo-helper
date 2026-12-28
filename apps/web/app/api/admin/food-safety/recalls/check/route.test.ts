import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, fetchMpiRecalls, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  fetchMpiRecalls: vi.fn(),
  prisma: {
    supplier: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
  },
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
vi.mock('@/lib/mpi-recalls.server', () => ({ fetchMpiRecalls }))

import { GET } from './route'

const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  fetchMpiRecalls.mockResolvedValue({
    recalls: [{ title: 'Tasti sesame snack recalled', url: 'https://www.mpi.govt.nz/recalled-food-products/tasti', year: '2026' }],
    status: 'OK',
  })
  prisma.supplier.findMany.mockResolvedValue([{ id: 's1', name: 'Tasti Products Limited' }])
  prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'i1', name: 'House Sauce' }])
  prisma.menuItem.findMany.mockResolvedValue([{ id: 'm1', name: 'HOUSE BURGER' }])
})

describe('GET /api/admin/food-safety/recalls/check', () => {
  it('requires session, records view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req('venueId=v2'))).status).toBe(403)
  })

  it('cross-checks the venue data against the MPI recall list (read-only)', async () => {
    const res = await GET(req('venueId=v1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(prisma.supplier.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { venueId: 'v1', deletedAt: null },
    }))
    const body = await res.json()
    expect(typeof body.checkedAt).toBe('string')
    expect(body.status).toBe('OK')
    expect(body.recallCount).toBe(1)
    expect(body.recalls).toEqual([{ title: 'Tasti sesame snack recalled', url: 'https://www.mpi.govt.nz/recalled-food-products/tasti', year: '2026' }])
    expect(body.matches).toHaveLength(1)
    expect(body.matches[0]).toMatchObject({
      kind: 'SUPPLIER',
      id: 's1',
      name: 'Tasti Products Limited',
      recallTitle: 'Tasti sesame snack recalled',
      reason: 'BRAND',
      confidence: 'HIGH',
    })
    expect(body.error).toBeUndefined()
    expect(body.warning).toBeUndefined()
  })

  it('returns the fetch error with an empty match list and still 200s', async () => {
    fetchMpiRecalls.mockResolvedValue({ recalls: [], error: 'THE MPI RECALLS PAGE TIMED OUT - TRY AGAIN' })
    const res = await GET(req())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('UNEXPECTED')
    expect(body.recallCount).toBe(0)
    expect(body.matches).toEqual([])
    expect(body.error).toContain('TIMED OUT')
  })

  it('returns UNEXPECTED status + warning for an unexpected recalls page (still 200, no-store)', async () => {
    fetchMpiRecalls.mockResolvedValue({
      recalls: [],
      status: 'UNEXPECTED',
      warning: 'MPI RECALLS PAGE LAYOUT CHANGED - 0 RECALLS PARSED - CHECK THE MPI LIST DIRECTLY',
    })
    const res = await GET(req('venueId=v1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await res.json()
    expect(body.status).toBe('UNEXPECTED')
    expect(body.recallCount).toBe(0)
    expect(body.matches).toEqual([])
    expect(body.warning).toContain('LAYOUT CHANGED')
    expect(body.error).toBeUndefined()
  })

  it('returns EMPTY status for a healthy recalls page with no entries', async () => {
    fetchMpiRecalls.mockResolvedValue({ recalls: [], status: 'EMPTY' })
    const res = await GET(req('venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('EMPTY')
    expect(body.recallCount).toBe(0)
    expect(body.matches).toEqual([])
    expect(body.warning).toBeUndefined()
  })

  it('uses the scoped venue for all three entity queries', async () => {
    await GET(req())
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { venueId: 'v1', deletedAt: null },
    }))
    expect(prisma.menuItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { venueId: 'v1', deletedAt: null },
    }))
  })
})
