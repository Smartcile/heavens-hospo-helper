import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  issuePremade: vi.fn(),
  logGiftCardEvent: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade: mocks.issuePremade }))
vi.mock('@/lib/gift-card-history', () => ({ logGiftCardEvent: mocks.logGiftCardEvent }))

import { POST } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function request(query = '', cookie?: string, body: unknown = { amount: 50, customerName: 'Sue Lane' }) {
  return new NextRequest(`http://localhost/api/admin/gift-cards/issue-next${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.issuePremade.mockResolvedValue({
    id: 'c1',
    number: '20260001',
    amount: 50,
    customerName: 'Sue Lane',
    status: 'ISSUED',
  })
  mocks.logGiftCardEvent.mockResolvedValue(undefined)
})

describe('POST /api/admin/gift-cards/issue-next', () => {
  it('requires a session and the issue grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(request())).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(request())
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.issue')
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('remains backward compatible without a venueId query (uses the active venue)', async () => {
    const res = await POST(request('', 'admin-active-venue=v2'))
    expect(res.status).toBe(201)
    expect(mocks.issuePremade).toHaveBeenCalledWith(
      'v2',
      expect.objectContaining({ amount: 50, customerName: 'Sue Lane' }),
    )
  })

  it('refuses ALL VENUES without an explicit venueId (400 VENUE_REQUIRED)', async () => {
    const res = await POST(request('', 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('resolves an explicit venueId under ALL VENUES (celebration subject venue)', async () => {
    const res = await POST(request('?venueId=v2', 'admin-active-venue=all'))
    expect(res.status).toBe(201)
    expect(mocks.issuePremade).toHaveBeenCalledWith(
      'v2',
      expect.objectContaining({ amount: 50, customerName: 'Sue Lane' }),
    )
    expect(mocks.logGiftCardEvent).toHaveBeenCalledWith('c1', 'ISSUED', expect.stringContaining('$50.00'))
  })

  it('refuses a manager targeting a venue other than their active venue (403, no issuance)', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(request('?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
    expect(mocks.logGiftCardEvent).not.toHaveBeenCalled()
  })

  it('accepts a manager naming their own active venue', async () => {
    mocks.getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(request('?venueId=v2', 'admin-active-venue=v2'))
    expect(res.status).toBe(201)
    expect(mocks.issuePremade).toHaveBeenCalledWith('v2', expect.objectContaining({ amount: 50 }))
  })

  it('refuses an inaccessible venue for ADMIN (403, no issuance)', async () => {
    const res = await POST(request('?venueId=v3'))
    expect(res.status).toBe(403)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })

  it('still validates the amount', async () => {
    const res = await POST(request('?venueId=v1', undefined, { amount: 0 }))
    expect(res.status).toBe(400)
    expect(mocks.issuePremade).not.toHaveBeenCalled()
  })
})
