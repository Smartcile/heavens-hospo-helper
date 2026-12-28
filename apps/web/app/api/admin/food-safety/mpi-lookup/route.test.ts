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
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/mpi-register.server', () => ({ lookupMpiRegister }))

import { GET } from './route'

const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const OK_RESULT = {
  query: 'Tasti',
  registers: [
    {
      register: 'FOOD_IMPORTER',
      results: [{ registrationNumber: 'FIMP000345' }],
      status: 'OK',
      fetchedAt: '2026-12-17T01:00:00.000Z',
      cached: false,
    },
    {
      register: 'FOOD_CONTROL_PLAN',
      results: [],
      status: 'EMPTY',
      fetchedAt: '2026-12-17T01:00:00.000Z',
      cached: false,
    },
  ],
  diagnostics: [
    {
      register: 'FOOD_IMPORTER',
      lastSuccessAt: '2026-12-17T01:00:00.000Z',
      lastErrorAt: null,
      lastStatus: 'OK',
      lastError: null,
      resultCount: 1,
    },
    {
      register: 'FOOD_CONTROL_PLAN',
      lastSuccessAt: '2026-12-17T01:00:00.000Z',
      lastErrorAt: null,
      lastStatus: 'EMPTY',
      lastError: null,
      resultCount: 0,
    },
  ],
  links: { fcpRegister: 'https://fcp', importerRegister: 'https://imp' },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  lookupMpiRegister.mockResolvedValue(OK_RESULT)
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

  it('looks up both registers and returns results, statuses, diagnostics + links with no-store', async () => {
    const res = await GET(req('q=%20Tasti%20&venueId=v1'))
    expect(res.status).toBe(200)
    expect(lookupMpiRegister).toHaveBeenCalledWith('Tasti')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await res.json()).toEqual(OK_RESULT)
  })

  it('passes through per-register UNEXPECTED errors with diagnostics and still 200s', async () => {
    lookupMpiRegister.mockResolvedValue({
      query: 'Tasti',
      registers: [
        {
          register: 'FOOD_IMPORTER',
          results: [],
          error: 'MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY',
          status: 'UNEXPECTED',
          fetchedAt: '2026-12-17T01:00:00.000Z',
          cached: false,
        },
        {
          register: 'FOOD_CONTROL_PLAN',
          results: [],
          error: 'THE REGISTER RETURNED HTTP 503',
          status: 'UNEXPECTED',
          fetchedAt: '2026-12-17T01:00:00.000Z',
          cached: false,
        },
      ],
      diagnostics: [
        {
          register: 'FOOD_IMPORTER',
          lastSuccessAt: null,
          lastErrorAt: '2026-12-17T01:00:00.000Z',
          lastStatus: 'UNEXPECTED',
          lastError: 'MPI REGISTER RESPONSE LAYOUT UNEXPECTED - CHECK THE REGISTER MANUALLY',
          resultCount: null,
        },
        {
          register: 'FOOD_CONTROL_PLAN',
          lastSuccessAt: null,
          lastErrorAt: '2026-12-17T01:00:00.000Z',
          lastStatus: 'UNEXPECTED',
          lastError: 'THE REGISTER RETURNED HTTP 503',
          resultCount: null,
        },
      ],
      links: { fcpRegister: 'https://fcp', importerRegister: 'https://imp' },
    })
    const res = await GET(req('q=Tasti&venueId=v1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await res.json()
    expect(body.registers[0]).toMatchObject({ status: 'UNEXPECTED', error: expect.stringContaining('LAYOUT UNEXPECTED') })
    expect(body.diagnostics[0]).toMatchObject({ lastStatus: 'UNEXPECTED', resultCount: null })
  })
})
