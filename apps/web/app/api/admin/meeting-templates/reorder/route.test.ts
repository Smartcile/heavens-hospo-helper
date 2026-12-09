import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  reorderMeetingTemplates: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-templates.server', () => ({
  reorderMeetingTemplates: mocks.reorderMeetingTemplates,
}))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(body?: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meeting-templates/reorder'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.reorderMeetingTemplates.mockResolvedValue({ ok: true, value: { updated: 2 } })
})

describe('POST /api/admin/meeting-templates/reorder', () => {
  it('requires manage and an order', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request({ venueId: 'v1', orderedIds: ['a'] }))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request({ venueId: 'v1', orderedIds: ['a'] }))).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    expect((await POST(request({ venueId: 'v1', orderedIds: [] }))).status).toBe(400)
    expect((await POST(request({ venueId: 'v1' }))).status).toBe(400)
  })

  it('delegates only string ids and passes a 422 through', async () => {
    const res = await POST(request({ venueId: 'v1', orderedIds: ['b', 4, 'a'] }))
    expect(res.status).toBe(200)
    expect(mocks.reorderMeetingTemplates).toHaveBeenCalledWith('v1', ['b', 'a'])

    mocks.reorderMeetingTemplates.mockResolvedValue({ ok: false, status: 422, error: 'SEND EVERY VENUE TEMPLATE EXACTLY ONCE' })
    const bad = await POST(request({ venueId: 'v1', orderedIds: ['a'] }))
    expect(bad.status).toBe(422)
  })

  it('rejects an inaccessible venue', async () => {
    expect((await POST(request({ venueId: 'v9', orderedIds: ['a'] }))).status).toBe(403)
  })
})
