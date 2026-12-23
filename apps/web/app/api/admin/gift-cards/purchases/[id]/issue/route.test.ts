import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  issueWooGiftCardPurchase: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-card-woo-purchases.server', () => ({
  issueWooGiftCardPurchase: mocks.issueWooGiftCardPurchase,
}))

import { POST } from './route'

const params = { params: { id: 'p1' } }
const req = (body: unknown = { venueId: 'v1' }) =>
  new NextRequest('http://localhost/api/admin/gift-cards/purchases/p1/issue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

function session(role: 'ADMIN' | 'MANAGER', venueId = 'v1', availableVenueIds = ['v1', 'v2']) {
  return { user: { id: 's1', role, venueId, availableVenueIds, name: 'BEA', email: 'bea@example.com' } }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.issueWooGiftCardPurchase.mockResolvedValue({
    status: 200,
    body: { purchase: { id: 'p1', status: 'ISSUED' }, card: { id: 'c1', number: '20260001' } },
  })
})

describe('POST /api/admin/gift-cards/purchases/[id]/issue', () => {
  it('requires a session and performance.giftcards.issue', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(req(), params)).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await POST(req(), params)
    expect(denied.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.issue',
    )
    expect(mocks.issueWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('issues the purchase in the scoped venue and passes the helper result through', async () => {
    const res = await POST(req({ venueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(mocks.issueWooGiftCardPurchase).toHaveBeenCalledWith('v2', 'p1')
    expect(await res.json()).toMatchObject({ purchase: { id: 'p1', status: 'ISSUED' } })
  })

  it('locks a manager to their active venue and refuses another venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    const res = await POST(req({ venueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect(mocks.issueWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('passes through unpaid/idempotent/conflict statuses', async () => {
    mocks.issueWooGiftCardPurchase.mockResolvedValue({
      status: 409,
      body: { error: 'PURCHASE IS UNPAID — ISSUE ONLY WHEN PAID' },
    })
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('ISSUE ONLY WHEN PAID')
  })
})
