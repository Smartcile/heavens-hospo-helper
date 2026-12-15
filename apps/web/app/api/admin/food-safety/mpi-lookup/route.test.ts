import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, lookupMpiRegister } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  lookupMpiRegister: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/mpi-register.server', () => ({ lookupMpiRegister }))

import { GET } from './route'

const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  lookupMpiRegister.mockResolvedValue({
    query: 'Tasti',
    registers: [
      { register: 'FOOD_IMPORTER', results: [{ registrationNumber: 'FIMP000345' }] },
      { register: 'FOOD_CONTROL_PLAN', results: [] },
    ],
    links: { fcpRegister: 'https://fcp', importerRegister: 'https://imp' },
  })
})

describe('GET /api/admin/food-safety/mpi-lookup', () => {
  it('requires session, inventory view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req('q=Tasti'))).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req('q=Tasti'))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req('q=Tasti'))).status).toBe(403)
  })

  it('requires a keyword of at least 2 characters', async () => {
    expect((await GET(req(''))).status).toBe(400)
    expect((await GET(req('q=a'))).status).toBe(400)
    expect((await GET(req('q=   '))).status).toBe(400)
    expect(lookupMpiRegister).not.toHaveBeenCalled()
  })

  it('looks up both registers and returns results + links with no-store', async () => {
    const res = await GET(req('q=%20Tasti%20&venueId=v1'))
    expect(res.status).toBe(200)
    expect(lookupMpiRegister).toHaveBeenCalledWith('Tasti')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await res.json()).toEqual({
      query: 'Tasti',
      registers: [
        { register: 'FOOD_IMPORTER', results: [{ registrationNumber: 'FIMP000345' }] },
        { register: 'FOOD_CONTROL_PLAN', results: [] },
      ],
      links: { fcpRegister: 'https://fcp', importerRegister: 'https://imp' },
    })
  })
})
