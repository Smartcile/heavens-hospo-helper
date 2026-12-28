import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, syncShiftSeatLinks, releaseSeatForShift } = vi.hoisted(() => ({
  prisma: {
    shift: { findUnique: vi.fn(), update: vi.fn() },
    staff: { findUnique: vi.fn() },
    calendarEvent: { findFirst: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  syncShiftSeatLinks: vi.fn(),
  releaseSeatForShift: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/open-shifts.server', () => ({ syncShiftSeatLinks, releaseSeatForShift }))

import { PUT, DELETE } from './route'

const params = { params: { id: 'sh1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function shift(venueId: string) {
  return {
    id: 'sh1',
    venueId,
    staffId: 's1',
    calendarEventId: null,
    deletedAt: null,
  }
}

function put(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/shifts/sh1', {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  })
}

function del(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/shifts/sh1', { method: 'DELETE', headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.shift.findUnique.mockResolvedValue(shift('v1'))
  prisma.shift.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...shift('v1'), ...data }))
  prisma.staff.findUnique.mockResolvedValue({ id: 's1', venueId: 'v1', departmentId: 'd1' })
  syncShiftSeatLinks.mockResolvedValue(undefined)
  releaseSeatForShift.mockResolvedValue(undefined)
})

describe('PUT /api/admin/shifts/[id]', () => {
  it('lets a manager edit a shift at their active shared venue (B3)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await PUT(put({ note: 'CHANGED' }, 'admin-active-venue=v2'), params)
    expect(res.status).toBe(200)
    expect(prisma.shift.update).toHaveBeenCalled()
  })

  it('refuses a single-venue manager editing another venue shift', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await PUT(put({ note: 'CHANGED' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.shift.update).not.toHaveBeenCalled()
  })

  it('lets an admin edit an accessible venue shift', async () => {
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await PUT(put({ note: 'CHANGED' }), params)
    expect(res.status).toBe(200)
  })

  it('rejects reassigning a shift to an ADMIN_ONLY profile with a 400 (#421)', async () => {
    prisma.staff.findUnique.mockResolvedValue({
      id: 's2',
      venueId: 'v1',
      departmentId: 'd1',
      workProfile: 'ADMIN_ONLY',
    })
    const res = await PUT(put({ staffId: 's2' }), params)
    expect(res.status).toBe(400)
    expect(prisma.shift.update).not.toHaveBeenCalled()
  })

  it('refuses an admin editing an inaccessible venue shift', async () => {
    prisma.shift.findUnique.mockResolvedValue(shift('v9'))
    const res = await PUT(put({ note: 'CHANGED' }), params)
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/admin/shifts/[id]', () => {
  it('refuses a single-venue manager deleting another venue shift (B3)', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await DELETE(del('admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.shift.update).not.toHaveBeenCalled()
  })

  it('lets a manager delete a shift at their active shared venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await DELETE(del('admin-active-venue=v2'), params)
    expect(res.status).toBe(200)
    expect(releaseSeatForShift).toHaveBeenCalled()
  })

  it('lets an admin delete an accessible venue shift', async () => {
    prisma.shift.findUnique.mockResolvedValue(shift('v2'))
    const res = await DELETE(del(), params)
    expect(res.status).toBe(200)
  })
})
