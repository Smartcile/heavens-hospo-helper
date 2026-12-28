import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, applyApprovedChangeSet } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  applyApprovedChangeSet: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/automation/apply.server', () => ({ applyApprovedChangeSet }))

import { POST } from './route'

const params = { params: { id: 'cs1' } }

function req(body: unknown) {
  return new NextRequest('http://localhost/api/admin/automation/change-sets/cs1/apply', {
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
  applyApprovedChangeSet.mockResolvedValue({
    ok: true,
    code: 'APPLIED',
    status: 'APPLIED',
    results: [{ changeId: 'ch1', targetKind: 'SUPPLIER_INVOICE', status: 'APPLIED', verified: true }],
  })
})

describe('POST /api/admin/automation/change-sets/[id]/apply', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(req({}), params)
    expect(res.status).toBe(401)
    expect(applyApprovedChangeSet).not.toHaveBeenCalled()
  })

  it('requires ops.automation.run', async () => {
    guardAccess.mockImplementation(async (_session, _req, key: string) =>
      key === 'ops.automation.run' ? NextResponse.json({ error: 'Forbidden' }, { status: 403 }) : null,
    )
    const res = await POST(req({}), params)
    expect(res.status).toBe(403)
    expect(applyApprovedChangeSet).not.toHaveBeenCalled()
  })

  it('also requires the target write grant ops.purchasing.edit', async () => {
    guardAccess.mockImplementation(async (_session, _req, key: string) =>
      key === 'ops.purchasing.edit' ? NextResponse.json({ error: 'Forbidden' }, { status: 403 }) : null,
    )
    const res = await POST(req({}), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.purchasing.edit')
    expect(applyApprovedChangeSet).not.toHaveBeenCalled()
  })

  it('passes the venue scoped by role and returns per-record results', async () => {
    const res = await POST(req({ venueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(applyApprovedChangeSet).toHaveBeenCalledWith({
      venueId: 'v2',
      changeSetId: 'cs1',
      actorId: 'u1',
    })
    expect(await res.json()).toMatchObject({
      status: 'APPLIED',
      results: [expect.objectContaining({ changeId: 'ch1', status: 'APPLIED', verified: true })],
    })
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
    await POST(req({ venueId: 'v2' }), params)
    expect(applyApprovedChangeSet).toHaveBeenCalledWith(expect.objectContaining({ venueId: 'v1' }))
  })

  it('maps a missing set to 404', async () => {
    applyApprovedChangeSet.mockResolvedValue({
      ok: false,
      code: 'NOT_FOUND',
      error: 'CHANGE SET NOT FOUND',
      results: [],
    })
    const res = await POST(req({}), params)
    expect(res.status).toBe(404)
  })

  it('maps a not-approved set to 409', async () => {
    applyApprovedChangeSet.mockResolvedValue({
      ok: false,
      code: 'NOT_APPROVED',
      error: 'CHANGE SET IS NOT APPROVED',
      results: [],
    })
    const res = await POST(req({}), params)
    expect(res.status).toBe(409)
  })

  it('reports claim conflicts as a 409', async () => {
    applyApprovedChangeSet.mockResolvedValue({
      ok: false,
      code: 'RECORD_CLAIMED',
      error: 'RECORD CLAIMED',
      conflicts: ['invoice:SUP1:INV-42'],
      results: [],
    })
    const res = await POST(req({}), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ conflicts: ['invoice:SUP1:INV-42'] })
  })

  it('returns 200 for an already-applied set', async () => {
    applyApprovedChangeSet.mockResolvedValue({
      ok: true,
      code: 'ALREADY_APPLIED',
      status: 'APPLIED',
      results: [],
    })
    const res = await POST(req({}), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'APPLIED', message: 'ALREADY APPLIED' })
  })
})
