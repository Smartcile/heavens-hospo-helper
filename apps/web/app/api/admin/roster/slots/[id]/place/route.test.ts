import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveScopedVenueId, requireScopedVenueId } = vi.hoisted(() => ({
  prisma: {
    rosterSlot: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    position: { findFirst: vi.fn() },
    shift: { createMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId, requireScopedVenueId }))
vi.mock('@/lib/venue-guard.server', () => ({
  venueScopeErrorResponse: (error: string) =>
    ({ status: error === 'VENUE_REQUIRED' ? 400 : 403, json: async () => ({ error }) }) as unknown as Response,
}))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest)
const params = { params: { id: 'slot1' } }

const slot = (overrides: Record<string, unknown> = {}) => ({
  id: 'slot1',
  venueId: 'v1',
  name: 'DUTY MANAGER',
  positionId: 'p1',
  startTime: '07:00',
  endTime: '16:00',
  breakMinutes: 30,
  headcount: 2,
  colour: '#111111',
  tag: null,
  isActive: true,
  deletedAt: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.rosterSlot.findUnique.mockResolvedValue(slot())
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', departmentId: 'd1' }])
  prisma.position.findFirst.mockResolvedValue({ id: 'p1' })
  prisma.shift.createMany.mockResolvedValue({ count: 1 })
})

describe('POST /api/admin/roster/slots/[id]/place', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)).status).toBe(401)
  })

  it('404s an unknown slot', async () => {
    prisma.rosterSlot.findUnique.mockResolvedValue(null)
    expect((await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)).status).toBe(404)
  })

  it('creates a DRAFT shift for each selected staff member and reports unfilled seats', async () => {
    const res = await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.created).toBe(1)
    expect(body.skippedSeats).toBe(1)
    const data = prisma.shift.createMany.mock.calls[0][0].data
    expect(data[0]).toMatchObject({
      staffId: 's1',
      venueId: 'v1',
      departmentId: 'd1',
      positionId: 'p1',
      startTime: '07:00',
      endTime: '16:00',
      breakMinutes: 30,
      status: 'DRAFT',
    })
    expect(data[0].date.toISOString().slice(0, 10)).toBe('2026-11-16')
  })

  it('clears a slot position that no longer exists', async () => {
    prisma.position.findFirst.mockResolvedValue(null)
    const res = await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.clearedPositionId).toBe('p1')
    expect(prisma.shift.createMany.mock.calls[0][0].data[0].positionId).toBeNull()
  })

  it('rejects selecting more staff than the headcount', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', departmentId: null },
      { id: 's2', departmentId: null },
      { id: 's3', departmentId: null },
    ])
    const res = await POST(req({ date: '2026-11-16', staffIds: ['s1', 's2', 's3'] }), params)
    expect(res.status).toBe(422)
    expect(prisma.shift.createMany).not.toHaveBeenCalled()
  })

  it('rejects an inactive slot', async () => {
    prisma.rosterSlot.findUnique.mockResolvedValue(slot({ isActive: false }))
    expect((await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)).status).toBe(409)
  })

  it('requires a date', async () => {
    expect((await POST(req({ staffIds: ['s1'] }), params)).status).toBe(400)
  })

  it('requires at least one staff member', async () => {
    expect((await POST(req({ date: '2026-11-16', staffIds: [] }), params)).status).toBe(422)
  })

  it('refuses a cross-venue slot', async () => {
    requireScopedVenueId.mockReturnValue({ venueId: 'v2' })
    expect((await POST(req({ date: '2026-11-16', staffIds: ['s1'] }), params)).status).toBe(403)
  })
})
