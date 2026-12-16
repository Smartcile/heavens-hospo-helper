import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  updateMeetingTemplate: vi.fn(),
  deleteMeetingTemplate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-templates.server', () => ({
  updateMeetingTemplate: mocks.updateMeetingTemplate,
  deleteMeetingTemplate: mocks.deleteMeetingTemplate,
}))

import { DELETE, PUT } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(url: string, body?: unknown): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${url}`),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

const params = { params: { id: 't1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.updateMeetingTemplate.mockResolvedValue({ ok: true, value: { id: 't1' } })
  mocks.deleteMeetingTemplate.mockResolvedValue({ ok: true, value: { id: 't1' } })
})

describe('PUT /api/admin/meeting-templates/[id]', () => {
  it('requires manage and delegates', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await PUT(request('/api/admin/meeting-templates/t1', { name: 'X' }), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await PUT(request('/api/admin/meeting-templates/t1?venueId=v1', { venueId: 'v1', name: 'X' }), params)
    expect(res.status).toBe(200)
    expect(mocks.updateMeetingTemplate).toHaveBeenCalledWith('v1', 't1', { venueId: 'v1', name: 'X' })
  })

  it('passes the built-in 403 through', async () => {
    mocks.updateMeetingTemplate.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'BUILT-IN TEMPLATES ARE READ-ONLY — DUPLICATE IT INSTEAD',
    })
    const res = await PUT(request('/api/admin/meeting-templates/t1?venueId=v1', { name: 'X' }), params)
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/admin/meeting-templates/[id]', () => {
  it('requires manage and delegates the venue check', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await DELETE(request('/api/admin/meeting-templates/t1?venueId=v1'), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await DELETE(request('/api/admin/meeting-templates/t1?venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(mocks.deleteMeetingTemplate).toHaveBeenCalledWith('v1', 't1')
  })
})
