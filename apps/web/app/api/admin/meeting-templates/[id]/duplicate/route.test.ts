import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  duplicateMeetingTemplate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-templates.server', () => ({
  duplicateMeetingTemplate: mocks.duplicateMeetingTemplate,
}))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(body?: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meeting-templates/t1/duplicate'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

const params = { params: { id: 't1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.duplicateMeetingTemplate.mockResolvedValue({ ok: true, value: { id: 't2' } })
})

describe('POST /api/admin/meeting-templates/[id]/duplicate', () => {
  it('requires manage', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request({}), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request({}), params)).status).toBe(403)
  })

  it('duplicates into the requested venue and honours a new name', async () => {
    const res = await POST(request({ venueId: 'v1', name: ' MY COPY ' }), params)
    expect(res.status).toBe(201)
    expect(mocks.duplicateMeetingTemplate).toHaveBeenCalledWith('v1', 't1', ' MY COPY ')
  })

  it('rejects an inaccessible venue and passes a 404 through', async () => {
    expect((await POST(request({ venueId: 'v9' }), params)).status).toBe(403)

    mocks.duplicateMeetingTemplate.mockResolvedValue({ ok: false, status: 404, error: 'TEMPLATE NOT FOUND' })
    const res = await POST(request({ venueId: 'v1' }), params)
    expect(res.status).toBe(404)
  })
})
