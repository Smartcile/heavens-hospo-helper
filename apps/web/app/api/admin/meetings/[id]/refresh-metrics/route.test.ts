import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  access: vi.fn(),
  meetingVenueId: vi.fn(),
  refreshMeetingMetrics: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: mocks.access }))
vi.mock('@/lib/meetings.server', () => ({
  meetingVenueId: mocks.meetingVenueId,
  refreshMeetingMetrics: mocks.refreshMeetingMetrics,
}))

import { POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds: [homeVenueId] } }
}

function request(body?: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/meetings/m1/refresh-metrics'),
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
  mocks.refreshMeetingMetrics.mockResolvedValue({ ok: true, value: { block: { id: 'b1' } } })
})

describe('POST /api/admin/meetings/[id]/refresh-metrics', () => {
  it('requires manage and a block id', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await POST(request({ blockId: 'b1' }), params)).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request({ blockId: 'b1' }), params)).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    expect((await POST(request({}), params)).status).toBe(400)
    expect((await POST(request({ blockId: '  ' }), params)).status).toBe(400)
  })

  it('delegates with the viewer permission checker and the optional dates', async () => {
    const res = await POST(request({ blockId: 'b1', from: '2026-12-01', to: '2026-12-07' }), params)
    expect(res.status).toBe(200)
    expect(mocks.refreshMeetingMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        meetingId: 'm1',
        blockId: 'b1',
        from: '2026-12-01',
        to: '2026-12-07',
      }),
    )
  })

  it('passes a 422 through when the caller can read no group', async () => {
    mocks.refreshMeetingMetrics.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'NO METRIC GROUPS AVAILABLE TO YOU',
    })
    const res = await POST(request({ blockId: 'b1' }), params)
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'NO METRIC GROUPS AVAILABLE TO YOU' })
  })
})
