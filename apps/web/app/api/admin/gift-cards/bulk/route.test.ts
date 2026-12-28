import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  premadeCards: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ premadeCards: mocks.premadeCards }))

import { POST } from './route'

const session = {
  user: {
    id: 's1',
    role: 'ADMIN',
    venueId: 'v1',
    name: 'BEA',
    availableVenueIds: ['v1'],
  },
}

const postReq = (body?: unknown) =>
  new NextRequest('http://localhost/api/admin/gift-cards/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.premadeCards.mockResolvedValue(['20270001', '20270002'])
})

describe('POST /api/admin/gift-cards/bulk', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(postReq({ count: 2 }))
    expect(res.status).toBe(401)
  })

  it('returns the guard response when the redeem grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ count: 2 }))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.premadeCards).not.toHaveBeenCalled()
  })

  it('creates cards for an explicit future year', async () => {
    const res = await POST(postReq({ count: 2, year: 2027 }))
    expect(res.status).toBe(201)
    expect(mocks.premadeCards).toHaveBeenCalledWith('v1', 2, 0, 2027)
    expect(await res.json()).toEqual({ numbers: ['20270001', '20270002'], count: 2 })
  })

  it('omits year when it is not supplied (backward compatible)', async () => {
    const res = await POST(postReq({ count: 1 }))
    expect(res.status).toBe(201)
    expect(mocks.premadeCards).toHaveBeenCalledWith('v1', 1, 0, undefined)
  })

  it.each([0, 1001, 1.5, '2', null])('rejects an invalid count (%s)', async (count) => {
    const res = await POST(postReq({ count }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Count must be a whole number between 1 and 1000')
    expect(mocks.premadeCards).not.toHaveBeenCalled()
  })

  it.each([2027.5, '2027', true])('rejects a non-integer year (%s)', async (year) => {
    const res = await POST(postReq({ count: 1, year }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('YEAR MUST BE A WHOLE NUMBER')
    expect(mocks.premadeCards).not.toHaveBeenCalled()
  })

  it('passes premadeCards range errors through as 400', async () => {
    mocks.premadeCards.mockRejectedValue(new Error('YEAR MUST BE A WHOLE YEAR BETWEEN 2026 AND 2029'))
    const res = await POST(postReq({ count: 1, year: 2020 }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('YEAR MUST BE')
  })
})
