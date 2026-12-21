import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    customerGroup: { findFirst: vi.fn() },
    giftCard: { findMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import { GET } from './route'

const session = {
  user: {
    id: 's1',
    role: 'ADMIN',
    venueId: 'v1',
    name: 'BEA',
    availableVenueIds: ['v1', 'v2'],
  },
}

const giftCardGroup = {
  swiftPosTypeActive: 4,
  swiftPosStatusActive: 1,
  swiftPosTypeRemoved: 4,
  swiftPosStatusRemoved: 0,
  exportEncoding: 'UTF8_BOM',
}

const getReq = (url: string, cookie?: string) =>
  new NextRequest(url, cookie ? { headers: { cookie } } : undefined)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.customerGroup.findFirst.mockResolvedValue(giftCardGroup)
  mocks.prisma.giftCard.findMany.mockResolvedValue([
    { number: '20260002', status: 'ISSUED', expiresAt: null },
    { number: '20260001', status: 'DRAFT', expiresAt: null },
  ])
})

describe('GET /api/admin/gift-cards/export', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    expect(res.status).toBe(401)
  })

  it('returns the guard response when the view grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.prisma.customerGroup.findFirst).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot access', async () => {
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v9'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.customerGroup.findFirst).not.toHaveBeenCalled()
  })

  it('returns a clear 422 when the GIFT CARDS group is missing', async () => {
    mocks.prisma.customerGroup.findFirst.mockResolvedValue(null)
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('GIFT CARDS GROUP NOT FOUND')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('returns a clear 422 when the group mapping codes are missing', async () => {
    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...giftCardGroup,
      swiftPosTypeActive: null,
    })
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('MAPPING IS MISSING')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('resolves the venue GIFT_CARDS group and exports the exact CSV shape with a BOM', async () => {
    const res = await GET(
      getReq('http://localhost/api/admin/gift-cards/export?venueId=v1&status=issued&year=2026&search=alice'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.customerGroup.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', slug: 'gift-cards', kind: 'GIFT_CARD', deletedAt: null },
      select: {
        swiftPosTypeActive: true,
        swiftPosStatusActive: true,
        swiftPosTypeRemoved: true,
        swiftPosStatusRemoved: true,
        exportEncoding: true,
      },
    })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        deletedAt: null,
        status: 'ISSUED',
        number: { startsWith: '2026' },
        OR: [
          { number: { contains: 'alice' } },
          { customerName: { contains: 'alice', mode: 'insensitive' } },
          { customerEmail: { contains: 'alice', mode: 'insensitive' } },
        ],
      },
      orderBy: { number: 'desc' },
      select: { number: true, status: true, expiresAt: true },
    })
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toMatch(
      /attachment; filename="gift-cards-swiftpos-\d{4}-\d{2}-\d{2}\.csv"/,
    )
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes)).toBe(
      'Gift Card Number,First Name,Last Name,Member Type,Member Status\r\n' +
        '20260002,Gift Card,20260002,4,1\r\n' +
        '20260001,Gift Card,20260001,4,0',
    )
  })

  it('exports checked cards (ids) instead of the filters when any are selected', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { number: '20260002', status: 'ISSUED', expiresAt: null },
    ])
    const res = await GET(
      getReq(
        'http://localhost/api/admin/gift-cards/export?venueId=v1&ids=id-2,id-1&status=issued&year=2025&search=ignored',
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, id: { in: ['id-2', 'id-1'] } },
      orderBy: { number: 'desc' },
      select: { number: true, status: true, expiresAt: true },
    })
    const text = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()))
    expect(text).toContain('20260002,Gift Card,20260002,4,1')
  })

  it('scopes the export to the active venue cookie', async () => {
    const res = await GET(
      getReq('http://localhost/api/admin/gift-cards/export', 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.customerGroup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v2' }),
      }),
    )
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v2' }),
      }),
    )
  })

  it('omits the BOM when the group encoding is UTF8', async () => {
    mocks.prisma.customerGroup.findFirst.mockResolvedValue({
      ...giftCardGroup,
      exportEncoding: 'UTF8',
    })
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([bytes[0], bytes[1], bytes[2]]).not.toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes).startsWith('Gift Card Number,')).toBe(true)
  })
})
