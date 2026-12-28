import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  linkGiftCardPosMember: vi.fn(),
  unlinkGiftCardPosMember: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/swiftpos-members.server', () => ({
  linkGiftCardPosMember: mocks.linkGiftCardPosMember,
  unlinkGiftCardPosMember: mocks.unlinkGiftCardPosMember,
}))

import { DELETE, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

const params = { params: { id: 'gc1' } }

function postReq(body: unknown, cookie?: string) {
  return new NextRequest('http://localhost/api/admin/gift-cards/gc1/pos-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

function delReq(cookie?: string) {
  return new NextRequest('http://localhost/api/admin/gift-cards/gc1/pos-link', {
    method: 'DELETE',
    ...(cookie ? { headers: { cookie } } : {}),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.linkGiftCardPosMember.mockResolvedValue({
    ok: true,
    cardId: 'gc1',
    number: '20260001',
    swiftPosMemberNumber: 20260009,
  })
  mocks.unlinkGiftCardPosMember.mockResolvedValue({
    ok: true,
    cardId: 'gc1',
    number: '20260001',
    swiftPosMemberNumber: null,
    unlinked: true,
  })
})

describe('POST /api/admin/gift-cards/[id]/pos-link', () => {
  it('returns 401 without a session before guard or library calls', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(postReq({ memberNumber: 20260009 }), params)
    expect(res.status).toBe(401)
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.linkGiftCardPosMember).not.toHaveBeenCalled()
  })

  it('enforces performance.giftcards.redeem (403)', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await POST(postReq({ memberNumber: 20260009 }), params)
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.linkGiftCardPosMember).not.toHaveBeenCalled()
  })

  it('scopes the write to the active venue cookie', async () => {
    const res = await POST(
      postReq({ memberNumber: 20260009 }, 'admin-active-venue=v2'),
      params,
    )
    expect(res.status).toBe(200)
    expect(mocks.linkGiftCardPosMember).toHaveBeenCalledWith({
      venueId: 'v2',
      cardId: 'gc1',
      memberNumber: 20260009,
    })
    expect(res.headers.get('cache-control')).toContain('no-store')
  })

  it('returns the linked card payload and passes the body memberNumber through', async () => {
    const res = await POST(postReq({ memberNumber: '20260009' }), params)
    expect(res.status).toBe(200)
    expect(mocks.linkGiftCardPosMember).toHaveBeenCalledWith({
      venueId: 'v1',
      cardId: 'gc1',
      memberNumber: '20260009',
    })
    expect(await res.json()).toEqual({
      success: true,
      cardId: 'gc1',
      number: '20260001',
      swiftPosMemberNumber: 20260009,
    })
  })

  it('passes through 422 invalid/unknown member, 404 card missing and 409 duplicate claim', async () => {
    for (const failure of [
      { status: 422, error: 'INVALID SWIFT POS MEMBER NUMBER' },
      { status: 422, error: 'SWIFT POS MEMBER #20260009 NOT FOUND' },
      { status: 404, error: 'GIFT CARD NOT FOUND' },
      { status: 409, error: 'SWIFT POS MEMBER #20260009 IS ALREADY CLAIMED BY CARD #20260002' },
    ]) {
      mocks.linkGiftCardPosMember.mockResolvedValueOnce({ ok: false, ...failure })
      const res = await POST(postReq({ memberNumber: 20260009 }), params)
      expect(res.status).toBe(failure.status)
      expect(await res.json()).toEqual({ error: failure.error })
    }
  })

  it('returns a generic 500 without echoing internals when the library throws', async () => {
    mocks.linkGiftCardPosMember.mockRejectedValue(
      new Error('connect failed postgres://user:secret@db/hospo'),
    )
    const res = await POST(postReq({ memberNumber: 20260009 }), params)
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'COULD NOT UPDATE SWIFT POS LINK' })
    expect(JSON.stringify(body)).not.toContain('postgres://')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})

describe('DELETE /api/admin/gift-cards/[id]/pos-link', () => {
  it('returns 401 without a session before guard or library calls', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(401)
    expect(mocks.guardAccess).not.toHaveBeenCalled()
    expect(mocks.unlinkGiftCardPosMember).not.toHaveBeenCalled()
  })

  it('enforces performance.giftcards.redeem (403)', async () => {
    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.unlinkGiftCardPosMember).not.toHaveBeenCalled()
  })

  it('locks a MANAGER to the validated active venue cookie', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    const res = await DELETE(delReq('admin-active-venue=v1'), params)
    expect(res.status).toBe(200)
    expect(mocks.unlinkGiftCardPosMember).toHaveBeenCalledWith({
      venueId: 'v1',
      cardId: 'gc1',
    })
  })

  it('unlinks and returns the cleared manual link', async () => {
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      cardId: 'gc1',
      number: '20260001',
      swiftPosMemberNumber: null,
      unlinked: true,
    })
  })

  it('passes through 404 and returns a generic 500 on unexpected errors', async () => {
    mocks.unlinkGiftCardPosMember.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: 'GIFT CARD NOT FOUND',
    })
    const missing = await DELETE(delReq(), params)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'GIFT CARD NOT FOUND' })

    mocks.unlinkGiftCardPosMember.mockRejectedValueOnce(new Error('db secret'))
    const failed = await DELETE(delReq(), params)
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ error: 'COULD NOT UPDATE SWIFT POS LINK' })
  })
})
