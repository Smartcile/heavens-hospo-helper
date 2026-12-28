import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  access: vi.fn(),
  meetingVenueId: vi.fn(),
  getMeetingDetail: vi.fn(),
  updateMeeting: vi.fn(),
  deleteMeeting: vi.fn(),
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
  updateMeeting: mocks.updateMeeting,
  deleteMeeting: mocks.deleteMeeting,
}))

import { DELETE, GET, PUT } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(method: string, body?: unknown, cookies?: Record<string, string>): NextRequest {
  return {
    method,
    nextUrl: new URL('http://localhost/api/admin/meetings/m1'),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => body,
  } as unknown as NextRequest
}

const params = { params: { id: 'm1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.access.mockResolvedValue({
    can: () => true,
    canView: true,
    canManage: true,
    canCreateTask: true,
  })
  mocks.meetingVenueId.mockResolvedValue('v1')
  mocks.getMeetingDetail.mockResolvedValue({ id: 'm1', blocks: [], actions: [] })
  mocks.updateMeeting.mockResolvedValue({ ok: true, value: { id: 'm1' } })
  mocks.deleteMeeting.mockResolvedValue(true)
})

describe('GET /api/admin/meetings/[id]', () => {
  it('requires a session, the view grant and a live meeting', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('GET'), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await GET(request('GET'), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    mocks.meetingVenueId.mockResolvedValue(null)
    expect((await GET(request('GET'), params)).status).toBe(404)
  })

  it('returns the detail with the access flags', async () => {
    const res = await GET(request('GET'), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      meeting: { id: 'm1' },
      canManage: true,
      canCreateTask: true,
    })
  })

  it('blocks a manager from another venue and an admin from an inaccessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    mocks.meetingVenueId.mockResolvedValue('v2')
    expect((await GET(request('GET'), params)).status).toBe(403)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1']))
    mocks.meetingVenueId.mockResolvedValue('v9')
    expect((await GET(request('GET'), params)).status).toBe(403)
  })
})

describe('PUT /api/admin/meetings/[id]', () => {
  it('requires manage and delegates with the viewer permission checker', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await PUT(request('PUT', {}), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await PUT(request('PUT', { title: 'X' }), params)
    expect(res.status).toBe(200)
    expect(mocks.updateMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ meetingId: 'm1', input: { title: 'X' } }),
    )
  })

  it('passes a server error through', async () => {
    mocks.updateMeeting.mockResolvedValue({ ok: false, status: 422, error: 'BAD' })
    const res = await PUT(request('PUT', {}), params)
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'BAD' })
  })
})

describe('DELETE /api/admin/meetings/[id]', () => {
  it('soft-deletes and 404s an unknown meeting', async () => {
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })

    mocks.deleteMeeting.mockResolvedValue(false)
    expect((await DELETE(request('DELETE'), params)).status).toBe(404)
  })

  it('requires manage', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await DELETE(request('DELETE'), params)).status).toBe(403)
  })
})
