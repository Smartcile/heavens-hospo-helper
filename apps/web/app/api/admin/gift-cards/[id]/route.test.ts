import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  deleteGiftCards: vi.fn(),
  prisma: {
    giftCardWooPurchase: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    giftCard: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ deleteGiftCards: mocks.deleteGiftCards }))
vi.mock('@/lib/customer-memberships.server', () => ({ syncGiftCardMembership: vi.fn() }))
vi.mock('@/lib/gift-card-history', () => ({
  appendHistoryEvent: vi.fn((history: unknown[], type: string, note: string) => [
    ...history,
    { at: '2026-12-23T00:00:00.000Z', type, note },
  ]),
  logGiftCardEvent: vi.fn(),
  logOrderEvent: vi.fn(),
}))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { DELETE, PUT } from './route'

const adminSession = {
  user: {
    id: 's1',
    role: 'ADMIN',
    venueId: 'v1',
    name: 'BEA',
    availableVenueIds: ['v1', 'v2'],
  },
}

const params = { params: { id: 'c1' } }
const delReq = (url = 'http://localhost/api/admin/gift-cards/c1', cookie?: string) =>
  new NextRequest(url, { method: 'DELETE', ...(cookie ? { headers: { cookie } } : {}) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(adminSession)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.deleteGiftCards.mockResolvedValue({ deleted: 1, skipped: [] })
  mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCardWooPurchase.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.giftCard.update.mockResolvedValue({ id: 'c1' })
})

describe('DELETE /api/admin/gift-cards/[id]', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(401)
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('returns the guard response when the redeem grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(403)
    expect(mocks.deleteGiftCards).not.toHaveBeenCalled()
  })

  it('deletes through the shared helper (DRAFT / VOIDED allowed)', async () => {
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(200)
    expect(mocks.deleteGiftCards).toHaveBeenCalledWith('v1', ['c1'])
    expect(await res.json()).toEqual({ success: true })
  })

  it('scopes the delete to the active-venue cookie', async () => {
    const res = await DELETE(delReq(undefined, 'admin-active-venue=v2'), params)
    expect(res.status).toBe(200)
    expect(mocks.deleteGiftCards).toHaveBeenCalledWith('v2', ['c1'])
  })

  it('returns 404 when the card is not found in the venue', async () => {
    mocks.deleteGiftCards.mockResolvedValue({ deleted: 0, skipped: [] })
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(404)
  })

  it('returns 400 for a non-deletable status', async () => {
    mocks.deleteGiftCards.mockResolvedValue({
      deleted: 0,
      skipped: [{ id: 'c1', number: '20260001', status: 'ISSUED' }],
    })
    const res = await DELETE(delReq(), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('ONLY DRAFT OR VOIDED CARDS CAN BE DELETED')
  })
})

describe('PUT /api/admin/gift-cards/[id]', () => {
  it('refuses to edit a SwiftPOS-reconciled card and writes nothing', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue({
      id: 'c1',
      number: '20260001',
      customerName: null,
      customerEmail: null,
      amount: 50,
      message: null,
      notes: null,
      status: 'ISSUED',
      history: [],
      swiftPosReconciledAt: new Date('2026-12-22T00:00:00.000Z'),
    })
    const res = await PUT(
      new NextRequest('http://localhost/api/admin/gift-cards/c1', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ notes: 'trying to edit', status: 'DRAFT' }),
      }),
      params,
    )
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('REDEEM IN SWIFT POS')
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  function wooCard(overrides: Record<string, unknown> = {}) {
    return {
      id: 'c1',
      number: '20260001',
      customerName: 'LIAM',
      customerEmail: null,
      amount: 100,
      message: 'Enjoy',
      notes: null,
      status: 'ISSUED',
      history: [],
      swiftPosReconciledAt: null,
      swiftPosPointsBalance: null,
      swiftPosBalanceSyncedAt: null,
      ...overrides,
    }
  }

  function putReq(body: unknown) {
    return new NextRequest('http://localhost/api/admin/gift-cards/c1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('blocks amount edits on a Woo-purchase-linked card awaiting SwiftPOS credit', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(wooCard())
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({ id: 'p1', status: 'ISSUED' })
    const res = await PUT(putReq({ amount: 150 }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('AWAITING SWIFT POS CREDIT')
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('blocks status edits (other than VOID) on a Woo-purchase-linked card', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(wooCard({ status: 'SENT' }))
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({ id: 'p1', status: 'ISSUED' })
    const res = await PUT(putReq({ status: 'REDEEMED' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('CANNOT BE STATUS CHANGED')
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('still allows contact/message/notes edits and an unchanged amount on a Woo-linked card', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(wooCard())
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({ id: 'p1', status: 'ISSUED' })
    const res = await PUT(
      putReq({ customerName: 'LIAM 2', notes: 'called', amount: 100 }),
      params,
    )
    expect(res.status).toBe(200)
    const data = mocks.prisma.giftCard.update.mock.calls[0][0].data
    expect(data.customerName).toBe('LIAM 2')
    expect(data.notes).toBe('called')
    expect(data.amount).toBeUndefined()
    expect(data.status).toBeUndefined()
  })

  it('allows VOID on a Woo-linked card and marks the purchase VOIDED', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValue(wooCard())
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({ id: 'p1', status: 'ISSUED' })
    const res = await PUT(putReq({ status: 'VOIDED' }), params)
    expect(res.status).toBe(200)
    const data = mocks.prisma.giftCard.update.mock.calls[0][0].data
    expect(data.status).toBe('VOIDED')
    expect(data.history.at(-1).note).toContain('WOO PURCHASE VOIDED')
    expect(mocks.prisma.giftCardWooPurchase.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'p1',
        venueId: 'v1',
        status: { in: ['PENDING', 'ISSUED'] },
        giftCardId: 'c1',
        deletedAt: null,
      },
      data: expect.objectContaining({ status: 'VOIDED', voidedAt: expect.any(Date) }),
    })
  })

  it('keeps a VOIDED/CANCELLED Woo-linked card locked (no status/amount resurrection)', async () => {
    for (const purchaseStatus of ['VOIDED', 'CANCELLED']) {
      mocks.prisma.giftCard.update.mockClear()
      mocks.prisma.giftCard.findFirst.mockResolvedValue(
        wooCard({ status: purchaseStatus === 'VOIDED' ? 'VOIDED' : 'SENT' }),
      )
      mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
        id: 'p1',
        status: purchaseStatus,
      })

      const revive = await PUT(putReq({ status: 'ISSUED' }), params)
      expect(revive.status).toBe(409)
      expect((await revive.json()).error).toContain(`A ${purchaseStatus} WOOCOMMERCE PURCHASE`)

      const amount = await PUT(putReq({ amount: 250 }), params)
      expect(amount.status).toBe(409)
      expect((await amount.json()).error).toContain('LOCKED IN HHH')
      expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
    }
  })
})
