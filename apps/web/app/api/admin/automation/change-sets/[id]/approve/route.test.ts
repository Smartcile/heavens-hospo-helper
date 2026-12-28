import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, approveChangeSet } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  approveChangeSet: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/automation/approval.server', () => ({ approveChangeSet }))

import { POST } from './route'

const params = { params: { id: 'cs1' } }

function req(body: unknown) {
  return new NextRequest('http://localhost/api/admin/automation/change-sets/cs1/approve', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  approveChangeSet.mockResolvedValue({
    ok: true,
    status: 'APPROVED',
    approved: ['ch1'],
    rejected: [],
  })
})

describe('POST /api/admin/automation/change-sets/[id]/approve', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(req({ approve: ['ch1'] }), params)
    expect(res.status).toBe(401)
    expect(approveChangeSet).not.toHaveBeenCalled()
  })

  it('requires the approve grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(req({ approve: ['ch1'] }), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.automation.approve')
    expect(approveChangeSet).not.toHaveBeenCalled()
  })

  it('passes the cleaned decision, actor and venue to the server half', async () => {
    const res = await POST(
      req({ venueId: 'v2', approve: [' ch1 ', 'ch1', '', 'ch2'], reject: ['ch3'], note: 'NOTE' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(approveChangeSet).toHaveBeenCalledWith({
      venueId: 'v2',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['ch1', 'ch2'],
      reject: ['ch3'],
      note: 'NOTE',
    })
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await POST(req({ venueId: 'v2', approve: ['ch1'] }), params)
    expect(approveChangeSet).toHaveBeenCalledWith(expect.objectContaining({ venueId: 'v1' }))
  })

  it('maps a missing set to 404', async () => {
    approveChangeSet.mockResolvedValue({ ok: false, code: 'NOT_FOUND', error: 'CHANGE SET NOT FOUND' })
    const res = await POST(req({ approve: ['ch1'] }), params)
    expect(res.status).toBe(404)
  })

  it('maps a settled set to 409', async () => {
    approveChangeSet.mockResolvedValue({
      ok: false,
      code: 'NOT_PENDING',
      error: 'CHANGE SET IS NOT PENDING APPROVAL',
    })
    const res = await POST(req({ approve: ['ch1'] }), params)
    expect(res.status).toBe(409)
  })

  it('maps an invalid plan to 422 with its errors', async () => {
    approveChangeSet.mockResolvedValue({
      ok: false,
      code: 'INVALID',
      error: 'APPROVAL PLAN IS NOT VALID',
      errors: ['CHANGE x HAS AN EXCEPTION'],
    })
    const res = await POST(req({ approve: ['x'] }), params)
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({
      error: 'APPROVAL PLAN IS NOT VALID',
      errors: ['CHANGE x HAS AN EXCEPTION'],
    })
  })
})
