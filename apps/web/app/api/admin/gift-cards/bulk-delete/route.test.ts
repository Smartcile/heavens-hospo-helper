import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  deleteGiftCards: vi.fn(),
  GIFT_CARD_BULK_DELETE_MAX: 500,
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({
  deleteGiftCards: mocks.deleteGiftCards,
  GIFT_CARD_BULK_DELETE_MAX: mocks.GIFT_CARD_BULK_DELETE_MAX,
}))

import { POST } from './route'

const adminSession = {
  user: {
    id: 's1',
    role: 'ADMIN',
    venueId: 'v1',
    name: 'BEA',
    availableVenueIds: ['v1', 'v2'],
  },
}

const postReq = (body?: unknown, url = 'http://localhost/api/admin/gift-cards/bulk-delete') =>
  new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(adminSession)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.deleteGiftCards.mockResolvedValue({ deleted: 2, skipped: [] })
})

describe('POST /api/admin/gift-cards/bulk-delete', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(postReq({ cardIds: ['c1'] }))
    expect(res.status).toBe(401)
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('returns the guard response when the redeem grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postReq({ cardIds: ['c1'] }))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it.each([
    ['missing body', undefined],
    ['missing cardIds', {}],
    ['empty cardIds', { cardIds: [] }],
    ['non-array cardIds', { cardIds: 'c1' }],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await POST(postReq(body))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Select at least one gift card')
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('rejects more than 500 ids before touching the database', async () => {
    const cardIds = Array.from({ length: 501 }, (_, i) => `c${i}`)
    const res = await POST(postReq({ cardIds }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('Too many cards — max 500')
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('scopes the delete to the requested accessible venue', async () => {
    const res = await POST(
      postReq({ cardIds: ['c1', 'c2'] }, 'http://localhost/api/admin/gift-cards/bulk-delete?venueId=v2'),
    )
    expect(res.status).toBe(200)
    expect(mocks.deleteGiftCards).toHaveBeenCalledWith('v2', ['c1', 'c2'])
    expect(await res.json()).toEqual({ deleted: 2, skipped: [] })
  })

  it('refuses a venue the session cannot access', async () => {
    const res = await POST(
      postReq({ cardIds: ['c1'] }, 'http://localhost/api/admin/gift-cards/bulk-delete?venueId=v9'),
    )
    expect(res.status).toBe(403)
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('returns the helper skipped list alongside the deleted count', async () => {
    mocks.deleteGiftCards.mockResolvedValue({
      deleted: 1,
      skipped: [{ id: 'c2', number: '20260002', status: 'ISSUED' }],
    })
    const res = await POST(
      postReq({ cardIds: ['c1', 'c2'] }, 'http://localhost/api/admin/gift-cards/bulk-delete?venueId=v1'),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      deleted: 1,
      skipped: [{ id: 'c2', number: '20260002', status: 'ISSUED' }],
    })
  })
})
