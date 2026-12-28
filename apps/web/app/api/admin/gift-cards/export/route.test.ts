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
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ GIFT_CARD_BULK_DELETE_MAX: 500 }))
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

const giftCardGroup = {
  swiftPosTypeActive: 4,
  swiftPosStatusActive: 1,
  swiftPosTypeRemoved: 4,
  swiftPosStatusRemoved: 0,
  exportEncoding: 'UTF8_BOM',
}

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

const ID_1 = uuid(1)
const ID_2 = uuid(2)

const getReq = (url: string, cookie?: string) =>
  new NextRequest(url, cookie ? { headers: { cookie } } : undefined)

const postReq = (url: string, body?: unknown, cookie?: string) =>
  new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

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
        '20260001,Gift Card,20260001,4,1',
    )
  })

  it('exports a mixed ALL filter with DRAFT cards active and VOIDED/REDEEMED cards removed', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { number: '20260004', status: 'ISSUED', expiresAt: null },
      { number: '20260003', status: 'DRAFT', expiresAt: null },
      { number: '20260002', status: 'VOIDED', expiresAt: null },
      { number: '20260001', status: 'REDEEMED', expiresAt: null },
    ])
    const res = await GET(getReq('http://localhost/api/admin/gift-cards/export?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null },
      }),
    )
    const text = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()))
    expect(text).toBe(
      'Gift Card Number,First Name,Last Name,Member Type,Member Status\r\n' +
        '20260004,Gift Card,20260004,4,1\r\n' +
        '20260003,Gift Card,20260003,4,1\r\n' +
        '20260002,Gift Card,20260002,4,0\r\n' +
        '20260001,Gift Card,20260001,4,0',
    )
  })

  it('dedupes ids and exports checked cards instead of the filters', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { number: '20260002', status: 'ISSUED', expiresAt: null },
    ])
    const res = await GET(
      getReq(
        `http://localhost/api/admin/gift-cards/export?venueId=v1&ids=${ID_2},${ID_1},${ID_2}&status=issued&year=2025&search=ignored`,
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, id: { in: [ID_2, ID_1] } },
      orderBy: { number: 'desc' },
      select: { number: true, status: true, expiresAt: true },
    })
    const text = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()))
    expect(text).toContain('20260002,Gift Card,20260002,4,1')
  })

  it('rejects an invalid or non-UUID ids query with 422', async () => {
    const res = await GET(
      getReq(`http://localhost/api/admin/gift-cards/export?venueId=v1&ids=${ID_1},not-a-uuid`),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('INVALID CARD ID')
    expect(mocks.prisma.customerGroup.findFirst).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('rejects an over-cap ids query with 422', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => uuid(i + 1))
    const res = await GET(
      getReq(`http://localhost/api/admin/gift-cards/export?venueId=v1&ids=${ids.join(',')}`),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('TOO MANY CARDS — MAX 500')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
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

describe('POST /api/admin/gift-cards/export', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', { cardIds: [ID_1] }),
    )
    expect(res.status).toBe(401)
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('returns the guard response when the view grant is missing', async () => {
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', { cardIds: [ID_1] }),
    )
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot access', async () => {
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v9', { cardIds: [ID_1] }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.customerGroup.findFirst).not.toHaveBeenCalled()
  })

  it('exports the posted cardIds (deduped) as CSV for large selections, including DRAFT cards as active', async () => {
    mocks.prisma.giftCard.findMany.mockResolvedValue([
      { number: '20260002', status: 'ISSUED', expiresAt: null },
      { number: '20260001', status: 'DRAFT', expiresAt: null },
    ])
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', {
        cardIds: [ID_2, ID_1, ID_2],
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, id: { in: [ID_2, ID_1] } },
      orderBy: { number: 'desc' },
      select: { number: true, status: true, expiresAt: true },
    })
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes)).toBe(
      'Gift Card Number,First Name,Last Name,Member Type,Member Status\r\n' +
        '20260002,Gift Card,20260002,4,1\r\n' +
        '20260001,Gift Card,20260001,4,1',
    )
  })

  it('accepts exactly 500 card ids', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => uuid(i + 1))
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', { cardIds: ids }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, id: { in: ids } },
      }),
    )
  })

  it('scopes the export to the active venue cookie', async () => {
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export', { cardIds: [ID_1] }, 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v2', deletedAt: null, id: { in: [ID_1] } },
      }),
    )
  })

  it.each([
    ['missing body', undefined, 'SELECT AT LEAST ONE GIFT CARD'],
    ['missing cardIds', {}, 'SELECT AT LEAST ONE GIFT CARD'],
    ['empty cardIds', { cardIds: [] }, 'SELECT AT LEAST ONE GIFT CARD'],
    ['non-array cardIds', { cardIds: ID_1 }, 'SELECT AT LEAST ONE GIFT CARD'],
    ['non-string id', { cardIds: [123] }, 'INVALID CARD ID'],
    ['invalid id', { cardIds: [ID_1, 'not-a-uuid'] }, 'INVALID CARD ID'],
  ])('rejects %s with 422', async (_label, body, error) => {
    const res = await POST(postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', body))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(error)
    expect(mocks.prisma.customerGroup.findFirst).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('rejects more than 500 card ids with 422', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => uuid(i + 1))
    const res = await POST(
      postReq('http://localhost/api/admin/gift-cards/export?venueId=v1', { cardIds: ids }),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('TOO MANY CARDS — MAX 500')
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })
})
