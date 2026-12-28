import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveScopedVenueId, requireScopedVenueId, releaseSeatForShift } = vi.hoisted(() => ({
  prisma: {
    rosterTemplate: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    position: { findMany: vi.fn() },
    shift: { findMany: vi.fn(), update: vi.fn(), createMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
  releaseSeatForShift: vi.fn(),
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
vi.mock('@/lib/open-shifts.server', () => ({ releaseSeatForShift }))

import { POST } from './route'

const req = (body: unknown) => ({ json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest)
const params = { params: { id: 't1' } }

function template(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    venueId: 'v1',
    deletedAt: null,
    shifts: [
      { id: 'ts1', staffId: 's1', positionId: 'p1', dayIndex: 0, startTime: '09:00', endTime: '17:00', breakMinutes: 30, colour: '#111111', tag: null, note: null, sortOrder: 0 },
      { id: 'ts2', staffId: 'gone', positionId: null, dayIndex: 6, startTime: '10:00', endTime: '14:00', breakMinutes: 0, colour: null, tag: null, note: null, sortOrder: 1 },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.rosterTemplate.findUnique.mockResolvedValue(template())
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', departmentId: 'd1' }])
  prisma.position.findMany.mockResolvedValue([{ id: 'p1' }])
  prisma.shift.findMany.mockResolvedValue([])
  prisma.shift.update.mockResolvedValue({})
  prisma.shift.createMany.mockResolvedValue({ count: 1 })
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
})

describe('POST /api/admin/roster/templates/[id]/apply', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(req({ venueId: 'v1', weekStart: '2026-11-30' }), params)).status).toBe(401)
  })

  it('404s an unknown template', async () => {
    prisma.rosterTemplate.findUnique.mockResolvedValue(null)
    expect((await POST(req({ venueId: 'v1', weekStart: '2026-11-30' }), params)).status).toBe(404)
  })

  it('creates DRAFT shifts in ADD mode and reports skipped staff', async () => {
    const res = await POST(req({ venueId: 'v1', weekStart: '2026-11-30', mode: 'ADD' }), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.created).toBe(1)
    expect(body.skippedStaffIds).toEqual(['gone'])
    expect(prisma.shift.findMany).not.toHaveBeenCalled()
    const data = prisma.shift.createMany.mock.calls[0][0].data
    expect(data[0]).toMatchObject({
      staffId: 's1',
      venueId: 'v1',
      departmentId: 'd1',
      positionId: 'p1',
      status: 'DRAFT',
      startTime: '09:00',
    })
    expect(data[0].date.toISOString().slice(0, 10)).toBe('2026-11-30')
  })

  it('soft-deletes and releases the target week in REPLACE mode', async () => {
    prisma.shift.findMany.mockResolvedValue([{ id: 'old1' }])
    const res = await POST(req({ venueId: 'v1', weekStart: '2026-11-30', mode: 'REPLACE' }), params)
    expect(res.status).toBe(200)
    expect(prisma.shift.update).toHaveBeenCalledWith({ where: { id: 'old1' }, data: { deletedAt: expect.any(Date) } })
    expect(releaseSeatForShift).toHaveBeenCalledWith('old1', prisma)
  })

  it('clears a position that no longer exists instead of risking an FK abort', async () => {
    prisma.position.findMany.mockResolvedValue([])
    const res = await POST(req({ venueId: 'v1', weekStart: '2026-11-30' }), params)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.clearedPositionIds).toEqual(['p1'])
    expect(prisma.shift.createMany.mock.calls[0][0].data[0].positionId).toBeNull()
  })

  it('422s when no active staff remain', async () => {
    prisma.staff.findMany.mockResolvedValue([])
    const res = await POST(req({ venueId: 'v1', weekStart: '2026-11-30' }), params)
    expect(res.status).toBe(422)
    expect(prisma.shift.createMany).not.toHaveBeenCalled()
  })

  it('refuses a template from another venue', async () => {
    requireScopedVenueId.mockReturnValue({ venueId: 'v2' })
    expect((await POST(req({ venueId: 'v2', weekStart: '2026-11-30' }), params)).status).toBe(403)
  })

  it('rejects an invalid week start', async () => {
    expect((await POST(req({ venueId: 'v1', weekStart: 'nope' }), params)).status).toBe(400)
  })
})
