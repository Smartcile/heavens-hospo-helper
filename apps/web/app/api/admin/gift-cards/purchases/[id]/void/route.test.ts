import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  voidWooGiftCardPurchase: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-card-woo-purchases.server', () => ({
  voidWooGiftCardPurchase: mocks.voidWooGiftCardPurchase,
}))

import { POST } from './route'

const params = { params: { id: 'p1' } }
const req = (body: unknown = { venueId: 'v1' }) =>
  new NextRequest('http://localhost/api/admin/gift-cards/purchases/p1/void', {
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
  mocks.voidWooGiftCardPurchase.mockResolvedValue({
    status: 200,
    body: { purchase: { id: 'p1', status: 'VOIDED' }, card: { id: 'c1', status: 'VOIDED' } },
  })
})

describe('POST /api/admin/gift-cards/purchases/[id]/void', () => {
  it('requires a session and performance.giftcards.redeem', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(req(), params)).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await POST(req(), params)
    expect(denied.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.redeem',
    )
    expect(mocks.voidWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('voids in the scoped venue with the acting staff name', async () => {
    const res = await POST(req({ venueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(mocks.voidWooGiftCardPurchase).toHaveBeenCalledWith('v2', 'p1', { actorName: 'BEA' })
    expect(await res.json()).toMatchObject({ purchase: { status: 'VOIDED' } })
  })

  it('refuses a different venue for a manager', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    const res = await POST(req({ venueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect(mocks.voidWooGiftCardPurchase).not.toHaveBeenCalled()
  })

  it('passes through 409 conflicts', async () => {
    mocks.voidWooGiftCardPurchase.mockResolvedValue({
      status: 409,
      body: { error: 'CARD #20260001 IS REDEEMED — IT CANNOT BE VOIDED' },
    })
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('CANNOT BE VOIDED')
  })
})
