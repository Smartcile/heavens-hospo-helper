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
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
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
    expect(body.recallCount).toBe(1)
    expect(body.recalls).toEqual([{ title: 'Tasti sesame snack recalled', url: 'https://www.mpi.govt.nz/recalled-food-products/tasti', year: '2026' }])
    expect(body.matches).toHaveLength(1)
    expect(body.matches[0]).toMatchObject({
      kind: 'SUPPLIER',
      id: 's1',
      name: 'Tasti Products Limited',
      recallTitle: 'Tasti sesame snack recalled',
    })
    expect(body.error).toBeUndefined()
  })

  it('returns the fetch error with an empty match list and still 200s', async () => {
    fetchMpiRecalls.mockResolvedValue({ recalls: [], error: 'THE MPI RECALLS PAGE TIMED OUT - TRY AGAIN' })
    const res = await GET(req())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.recallCount).toBe(0)
    expect(body.matches).toEqual([])
    expect(body.error).toContain('TIMED OUT')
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
