import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  listMeetingTemplates: vi.fn(),
  createMeetingTemplate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meeting-templates.server', () => ({
  listMeetingTemplates: mocks.listMeetingTemplates,
  createMeetingTemplate: mocks.createMeetingTemplate,
}))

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
  mocks.listMeetingTemplates.mockResolvedValue([{ id: 't1' }])
  mocks.createMeetingTemplate.mockResolvedValue({ ok: true, value: { id: 't2' } })
})

describe('GET /api/admin/meeting-templates', () => {
  it('requires view and resolves the venue', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/meeting-templates'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await GET(request('/api/admin/meeting-templates'))).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await GET(request('/api/admin/meeting-templates?venueId=v1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ templates: [{ id: 't1' }] })
  })

  it('locks a manager to the active venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    await GET(request('/api/admin/meeting-templates?venueId=v1', undefined, { 'admin-active-venue': 'v2' }))
    expect(mocks.listMeetingTemplates).toHaveBeenCalledWith('v2')
  })
})

describe('POST /api/admin/meeting-templates', () => {
  it('requires manage and creates in the requested venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await POST(request('/api/admin/meeting-templates', { name: 'X' }))).status).toBe(403)

    mocks.guardAccess.mockResolvedValue(null)
    const res = await POST(request('/api/admin/meeting-templates', { venueId: 'v1', name: 'WEEKLY' }))
    expect(res.status).toBe(201)
    expect(mocks.createMeetingTemplate).toHaveBeenCalledWith('v1', { venueId: 'v1', name: 'WEEKLY' })
  })

  it('rejects an inaccessible venue and passes a validation error through', async () => {
    expect(
      (await POST(request('/api/admin/meeting-templates', { venueId: 'v9', name: 'X' }))).status,
    ).toBe(403)

    mocks.createMeetingTemplate.mockResolvedValue({ ok: false, status: 422, error: 'A TEMPLATE NAME IS REQUIRED' })
    const res = await POST(request('/api/admin/meeting-templates', { venueId: 'v1' }))
    expect(res.status).toBe(422)
  })
})
