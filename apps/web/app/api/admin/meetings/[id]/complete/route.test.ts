import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  meetingVenueId: vi.fn(),
  completeMeeting: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meetings.server', () => ({
  meetingVenueId: mocks.meetingVenueId,
  completeMeeting: mocks.completeMeeting,
}))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meetings/m1/complete'),
    cookies: { get: () => undefined },
    json: async () => ({}),
  } as unknown as NextRequest
}

const params = { params: { id: 'm1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.meetingVenueId.mockResolvedValue('v1')
  mocks.completeMeeting.mockResolvedValue({ ok: true, value: { id: 'm1' } })
})

describe('POST /api/admin/meetings/[id]/complete', () => {
  it('requires manage, a live meeting and venue access', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request(), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request(), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.meetingVenueId.mockResolvedValue(null)
    expect((await POST(request(), params)).status).toBe(404)

    mocks.meetingVenueId.mockResolvedValue('v2')
    expect((await POST(request(), params)).status).toBe(403)
  })

  it('completes and passes a 409 through', async () => {
    expect((await POST(request(), params)).status).toBe(200)
    mocks.completeMeeting.mockResolvedValue({ ok: false, status: 409, error: 'ONLY A SCHEDULED MEETING CAN BE COMPLETED' })
    expect((await POST(request(), params)).status).toBe(409)
  })
})
