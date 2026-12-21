import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  premadeCards: vi.fn(),
  prisma: {
    giftCard: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ premadeCards: mocks.premadeCards }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { GET, POST } from './route'

const session = {
  user: {
    id: 's1',
    role: 'ADMIN',
    venueId: 'v1',
    name: 'BEA',
    availableVenueIds: ['v1', 'v2'],
  },
}

const getReq = (url: string) => new NextRequest(url)
const postReq = (url: string, body?: unknown) =>
  new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.premadeCards.mockResolvedValue(['20260001'])
  mocks.prisma.giftCard.findMany.mockResolvedValue([])
  mocks.prisma.giftCard.findFirst.mockResolvedValue({ id: 'c1', number: '20260001' })
})

describe('GET /api/admin/gift-cards', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(getReq('http://localhost/api/admin/gift-cards?venueId=v1'))
    expect(res.status).toBe(401)
  })

  it('returns the guard response when the view grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq('http://localhost/api/admin/gift-cards?venueId=v1'))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.view',
    )
  })

  it('caps at 500 cards ordered by number desc in the query', async () => {
    const res = await GET(
      getReq('http://localhost/api/admin/gift-cards?venueId=v2&status=draft&year=2026&search=alice'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        venueId: 'v2',
        status: 'DRAFT',
        number: { startsWith: '2026' },
        OR: [
          { number: { contains: 'alice' } },
          { customerName: { contains: 'alice', mode: 'insensitive' } },
          { customerEmail: { contains: 'alice', mode: 'insensitive' } },
        ],
      },
      orderBy: { number: 'desc' },
      take: 500,
      include: { wooOrder: { select: { orderNumber: true } } },
    })
  })

  it('refuses a venue the session cannot access', async () => {
    const res = await GET(getReq('http://localhost/api/admin/gift-cards?venueId=v3'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/gift-cards', () => {
  it('creates one card in the requested future year', async () => {
    const futureYear = new Date().getFullYear() + 1
    mocks.premadeCards.mockResolvedValue([`${futureYear}0001`])
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards?venueId=v1', { year: futureYear }),
    )
    expect(res.status).toBe(201)
    expect(mocks.premadeCards).toHaveBeenCalledWith('v1', 1, 0, futureYear)
    expect(await res.json()).toEqual({ id: 'c1', number: '20260001' })
  })

  it('omits year when no body is sent (backward compatible)', async () => {
    const res = await POST(postReq('http://localhost/api/admin/gift-cards?venueId=v1'))
    expect(res.status).toBe(201)
    expect(mocks.premadeCards).toHaveBeenCalledWith('v1', 1, 0, undefined)
  })

  it.each([2026.5, '2027', true])('rejects a non-integer year (%s)', async (year) => {
    const res = await POST(postReq('http://localhost/api/admin/gift-cards?venueId=v1', { year }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('YEAR MUST BE A WHOLE NUMBER')
    expect(mocks.premadeCards).not.toHaveBeenCalled()
  })

  it('passes out-of-range year errors through as 400', async () => {
    mocks.premadeCards.mockRejectedValue(new Error('YEAR MUST BE A WHOLE YEAR BETWEEN 2026 AND 2029'))
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards?venueId=v1', { year: 2020 }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('YEAR MUST BE')
  })

  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(postReq('http://localhost/api/admin/gift-cards?venueId=v1', { year: 2027 }))
    expect(res.status).toBe(401)
  })
})
