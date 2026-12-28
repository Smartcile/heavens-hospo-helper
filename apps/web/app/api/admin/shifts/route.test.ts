import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, syncShiftSeatLinks } = vi.hoisted(() => ({
  prisma: {
    staff: { findUnique: vi.fn() },
    shift: { create: vi.fn() },
    calendarEvent: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  syncShiftSeatLinks: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/open-shifts.server', () => ({ syncShiftSeatLinks }))

import { POST } from './route'

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function post(venueStaffId: string, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/shifts', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      staffId: venueStaffId,
      date: '2026-12-14',
      startTime: '09:00',
      endTime: '17:00',
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.staff.findUnique.mockResolvedValue({ venueId: 'v1', departmentId: 'd1' })
  prisma.shift.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'sh1', ...data }))
  syncShiftSeatLinks.mockResolvedValue(undefined)
})

describe('POST /api/admin/shifts', () => {
  it('lets a manager create a shift at their active shared venue (B3)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2', departmentId: 'd2' })
    const res = await POST(post('s2', 'admin-active-venue=v2'))
    expect(res.status).toBe(201)
    expect(prisma.shift.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2', staffId: 's2' }) }),
    )
  })

  it('refuses a single-venue manager creating a shift for another venue', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2', departmentId: 'd2' })
    const res = await POST(post('s2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.shift.create).not.toHaveBeenCalled()
  })

  it('lets an admin create a shift at an accessible venue', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2', departmentId: 'd2' })
    const res = await POST(post('s2'))
    expect(res.status).toBe(201)
    expect(prisma.shift.create).toHaveBeenCalled()
  })

  it('refuses an admin shift at an inaccessible venue', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v9', departmentId: null })
    const res = await POST(post('s9'))
    expect(res.status).toBe(403)
    expect(prisma.shift.create).not.toHaveBeenCalled()
  })

  it('rejects an ADMIN_ONLY target with a 400 (#421)', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v1', departmentId: null, workProfile: 'ADMIN_ONLY' })
    const res = await POST(post('s1'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'ADMIN ACCESS ONLY PROFILES CANNOT BE ROSTERED' })
    expect(prisma.shift.create).not.toHaveBeenCalled()
  })
})
