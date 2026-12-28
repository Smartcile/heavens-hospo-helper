import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  access: vi.fn(),
  listMeetings: vi.fn(),
  createMeeting: vi.fn(),
  staffOptions: vi.fn(),
  listTemplates: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: mocks.access }))
vi.mock('@/lib/meetings.server', () => ({
  listMeetings: mocks.listMeetings,
  createMeeting: mocks.createMeeting,
  meetingStaffOptions: mocks.staffOptions,
}))
vi.mock('@/lib/meeting-templates.server', () => ({ listMeetingTemplates: mocks.listTemplates }))

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(url: string, body?: unknown, cookies?: Record<string, string>): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${url}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
    json: async () => body,
  } as unknown as NextRequest
}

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
  mocks.listMeetings.mockResolvedValue([{ id: 'm1' }])
  mocks.listTemplates.mockResolvedValue([{ id: 't1' }])
  mocks.staffOptions.mockResolvedValue([{ id: 's1', name: 'MANAGER, BOH', role: 'MANAGER' }])
})

describe('GET /api/admin/meetings', () => {
  it('requires a session and the view grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/meetings'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await GET(request('/api/admin/meetings'))).status).toBe(403)
  })

  it('returns meetings, templates, staff options and the access flags', async () => {
    const res = await GET(request('/api/admin/meetings?venueId=v1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).toMatchObject({
      venueId: 'v1',
      canManage: true,
      canCreateTask: true,
      meetings: [{ id: 'm1' }],
      templates: [{ id: 't1' }],
    })
    expect(mocks.access).toHaveBeenCalledWith(expect.anything(), 'v1')
  })

  it('uses the active venue when no venue is named', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    await GET(request('/api/admin/meetings', undefined, { 'admin-active-venue': 'v2' }))
    expect(mocks.listMeetings).toHaveBeenCalledWith('v2')
  })
})

describe('POST /api/admin/meetings', () => {
  it('requires a session and the manage grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request('/api/admin/meetings', {}))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request('/api/admin/meetings', {}))).status).toBe(403)
  })

  it('creates in the requested venue for an admin', async () => {
    mocks.createMeeting.mockResolvedValue({ ok: true, value: { id: 'new-1' } })
    const res = await POST(request('/api/admin/meetings', { venueId: 'v1', title: 'X' }))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: 'new-1' })
    expect(mocks.createMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', createdById: 'staff-1' }),
    )
  })

  it('locks a manager to the active venue and passes a server error through', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    mocks.createMeeting.mockResolvedValueOnce({ ok: true, value: { id: 'new-1' } })
    await POST(request('/api/admin/meetings', { venueId: 'v2' }, { 'admin-active-venue': 'v2' }))
    expect(mocks.createMeeting.mock.calls[0][0].venueId).toBe('v2')

    mocks.createMeeting.mockResolvedValueOnce({ ok: false, status: 422, error: 'BAD' })
    const res = await POST(request('/api/admin/meetings', { venueId: 'v2' }, { 'admin-active-venue': 'v2' }))
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'BAD' })
  })

  it('rejects an inaccessible venue for an admin', async () => {
    const res = await POST(
      request('/api/admin/meetings', { venueId: 'v9' }),
    )
    expect(res.status).toBe(403)
    expect(mocks.createMeeting).not.toHaveBeenCalled()
  })
})
