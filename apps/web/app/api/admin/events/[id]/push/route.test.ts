import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, pushEventToBookings } = vi.hoisted(() => ({
  prisma: { event: { findFirst: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  pushEventToBookings: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/event-booking', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-booking')>()
  return { ...actual, pushEventToBookings }
})

import { POST } from '@/app/api/admin/events/[id]/push/route'

const params = { params: { id: 'e1' } }

function request(): NextRequest {
  return new NextRequest('http://localhost/api/admin/events/e1/push', { method: 'POST' })
}

const BLOCKER = {
  source: 'BOOKING' as const,
  id: 'b2',
  roomId: 'a1',
  roomName: 'ROOM A',
  title: 'OTHER PARTY',
  startsAt: '2026-12-12 18:00',
  endsAt: '2026-12-12 20:00',
  allDay: false,
  href: '/admin/ops?tab=bookings',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.event.findFirst.mockResolvedValue({ venueId: 'v1' })
  pushEventToBookings.mockResolvedValue({ ok: true, bookingId: 'b1', orderId: null, orderNumber: null, seatedTableIds: [], warnings: [] })
})

describe('POST /api/admin/events/[id]/push — room occupancy (#305)', () => {
  it('returns the 409 contract when the push is blocked', async () => {
    pushEventToBookings.mockResolvedValue({
      ok: false,
      reason: 'ROOM_BLOCKED',
      areaName: 'ROOM A',
      blockers: [BLOCKER],
    })
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'ROOM BLOCKED — ROOM A',
      code: 'ROOM_BLOCKED',
      canOverride: false,
      blockers: [BLOCKER],
    })
  })

  it('pushes a stamped event through', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(200)
    expect((await res.json()).bookingId).toBe('b1')
  })
})
