import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  access: vi.fn(),
  meetingVenueId: vi.fn(),
  getMeetingDetail: vi.fn(),
  createMeetingAction: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: mocks.access }))
vi.mock('@/lib/meetings.server', () => ({
  meetingVenueId: mocks.meetingVenueId,
  getMeetingDetail: mocks.getMeetingDetail,
}))
vi.mock('@/lib/meeting-actions.server', () => ({ createMeetingAction: mocks.createMeetingAction }))

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(body?: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meetings/m1/actions'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

const params = { params: { id: 'm1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.access.mockResolvedValue({ can: () => true, canView: true, canManage: true, canCreateTask: true })
  mocks.meetingVenueId.mockResolvedValue('v1')
  mocks.getMeetingDetail.mockResolvedValue({ actions: [{ id: 'a1' }] })
  mocks.createMeetingAction.mockResolvedValue({ ok: true, value: { id: 'a2' } })
})

describe('GET /api/admin/meetings/[id]/actions', () => {
  it('requires view, a live meeting and venue access', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request(), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await GET(request(), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.meetingVenueId.mockResolvedValue(null)
    expect((await GET(request(), params)).status).toBe(404)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.meetingVenueId.mockResolvedValue('v2')
    expect((await GET(request(), params)).status).toBe(403)
  })

  it('returns the actions and manage flag', async () => {
    const res = await GET(request(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ actions: [{ id: 'a1' }], canManage: true })
  })
})

describe('POST /api/admin/meetings/[id]/actions', () => {
  it('requires manage and delegates', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request({ text: 'X' }), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await POST(request({ text: 'ORDER GLASSES' }), params)
    expect(res.status).toBe(201)
    expect(mocks.createMeetingAction).toHaveBeenCalledWith('m1', { text: 'ORDER GLASSES' })
  })

  it('passes a validation error through', async () => {
    mocks.createMeetingAction.mockResolvedValue({ ok: false, status: 422, error: 'THE ACTION TEXT IS REQUIRED' })
    const res = await POST(request({}), params)
    expect(res.status).toBe(422)
  })
})
