import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  nextDraft: vi.fn(),
  nextPremadeNumber: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({
  nextDraft: mocks.nextDraft,
  nextPremadeNumber: mocks.nextPremadeNumber,
}))

import { GET } from './route'

function request(query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/gift-cards/next-number${query}`, {
    ...(cookie ? { headers: { cookie } } : {}),
  })
}

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.nextDraft.mockResolvedValue(null)
  mocks.nextPremadeNumber.mockResolvedValue('20260201')
})

describe('GET /api/admin/gift-cards/next-number', () => {
  it('requires a session and performance.giftcards.view', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request())).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await GET(request())
    expect(denied.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.nextDraft).not.toHaveBeenCalled()
  })

  it('returns the next draft and its number when one exists', async () => {
    mocks.nextDraft.mockResolvedValue({ id: 'd1', number: '20260012' })
    const res = await GET(request('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(mocks.nextDraft).toHaveBeenCalledWith('v2')
    expect(mocks.nextPremadeNumber).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({
      draft: { id: 'd1', number: '20260012' },
      nextNumber: '20260012',
    })
  })

  it('previews the premade current-year number (20260201) when no draft remains', async () => {
    mocks.nextDraft.mockResolvedValue(null)
    const res = await GET(request())
    expect(res.status).toBe(200)
    expect(mocks.nextPremadeNumber).toHaveBeenCalledWith('v1')
    expect(await res.json()).toEqual({ draft: null, nextNumber: '20260201' })
  })
})
