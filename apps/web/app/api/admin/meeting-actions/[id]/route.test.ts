import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  meetingActionVenueId: vi.fn(),
  updateMeetingAction: vi.fn(),
  deleteMeetingAction: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-actions.server', () => ({
  meetingActionVenueId: mocks.meetingActionVenueId,
  updateMeetingAction: mocks.updateMeetingAction,
  deleteMeetingAction: mocks.deleteMeetingAction,
}))

import { DELETE, PUT } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(body?: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meeting-actions/a1'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

const params = { params: { id: 'a1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.meetingActionVenueId.mockResolvedValue('v1')
  mocks.updateMeetingAction.mockResolvedValue({ ok: true, value: { id: 'a1' } })
  mocks.deleteMeetingAction.mockResolvedValue(true)
})

describe('PUT /api/admin/meeting-actions/[id]', () => {
  it('requires manage, a live action and venue access', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await PUT(request({ text: 'X' }), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await PUT(request({ text: 'X' }), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.meetingActionVenueId.mockResolvedValue(null)
    expect((await PUT(request({ text: 'X' }), params)).status).toBe(404)

    mocks.meetingActionVenueId.mockResolvedValue('v2')
    expect((await PUT(request({ text: 'X' }), params)).status).toBe(403)
  })

  it('delegates and passes an error through', async () => {
    expect((await PUT(request({ text: 'ORDER GLASSES' }), params)).status).toBe(200)
    expect(mocks.updateMeetingAction).toHaveBeenCalledWith('a1', { text: 'ORDER GLASSES' })

    mocks.updateMeetingAction.mockResolvedValue({ ok: false, status: 409, error: 'BUSY' })
    expect((await PUT(request({ text: 'X' }), params)).status).toBe(409)
  })
})

describe('DELETE /api/admin/meeting-actions/[id]', () => {
  it('soft-deletes and 404s a missing action', async () => {
    expect((await DELETE(request(), params)).status).toBe(200)
    mocks.deleteMeetingAction.mockResolvedValue(false)
    expect((await DELETE(request(), params)).status).toBe(404)
  })

  it('blocks another venue', async () => {
    mocks.meetingActionVenueId.mockResolvedValue('v2')
    expect((await DELETE(request(), params)).status).toBe(403)
  })
})
