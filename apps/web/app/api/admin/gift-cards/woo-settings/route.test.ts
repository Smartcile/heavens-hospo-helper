import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  prisma: {
    venue: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccess: mocks.canAccess,
}))

import { GET, PUT } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: {
      id: 'staff-1',
      role,
      venueId: homeVenueId,
      availableVenueIds,
      name: 'BEA',
      email: 'bea@example.com',
    },
  }
}

function getReq(path: string, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'GET',
    ...(cookie ? { headers: { cookie } } : {}),
  })
}

function putReq(path: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

function rawPutReq(path: string, raw: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: raw,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccess.mockResolvedValue(true)
  mocks.prisma.venue.findUnique.mockResolvedValue({
    id: 'v1',
    giftCardWooCategoryId: '42',
    giftCardWooCategoryName: 'GIFT CARDS',
  })
  mocks.prisma.venue.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    giftCardWooCategoryId: data.giftCardWooCategoryId ?? null,
    giftCardWooCategoryName: data.giftCardWooCategoryName ?? null,
  }))
})

describe('GET /api/admin/gift-cards/woo-settings', () => {
  it('requires a session and performance.giftcards.view', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq('/api/admin/gift-cards/woo-settings'))).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await GET(getReq('/api/admin/gift-cards/woo-settings'))
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.guardAccess).toHaveBeenLastCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'staff-1' }) }),
      expect.anything(),
      'performance.giftcards.view',
    )
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns the venue category link and canEdit for the scoped venue', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings?venueId=v2'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v2', deletedAt: null },
      select: { giftCardWooCategoryId: true, giftCardWooCategoryName: true },
    })
    expect(mocks.canAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.issue',
    )
    expect(await res.json()).toEqual({
      venueId: 'v2',
      giftCardCategoryId: '42',
      giftCardCategoryName: 'GIFT CARDS',
      canEdit: true,
    })
  })

  it('returns nulls for an unlinked venue and canEdit false without the issue grant', async () => {
    mocks.canAccess.mockResolvedValue(false)
    mocks.prisma.venue.findUnique.mockResolvedValue({
      giftCardWooCategoryId: null,
      giftCardWooCategoryName: null,
    })
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings?venueId=v1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      venueId: 'v1',
      giftCardCategoryId: null,
      giftCardCategoryName: null,
      canEdit: false,
    })
  })

  it('locks a single-venue manager to their active venue even when another venue is requested', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await GET(
      getReq('/api/admin/gift-cards/woo-settings?venueId=v2', 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v1', deletedAt: null } }),
    )
  })

  it('refuses a manager whose effective venue cannot be resolved', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: '', availableVenueIds: [] },
    })
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('refuses an inaccessible venue for an ADMIN', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings?venueId=v3'))
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.findUnique).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing or soft-deleted venue', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings?venueId=v1'))
    expect(res.status).toBe(404)
  })

  it('never echoes internal errors', async () => {
    mocks.prisma.venue.findUnique.mockRejectedValue(
      new Error('postgres://user:secret@host/db failed'),
    )
    const res = await GET(getReq('/api/admin/gift-cards/woo-settings?venueId=v1'))
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.error).toBe('COULD NOT LOAD WOOCOMMERCE SETTINGS')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})

describe('PUT /api/admin/gift-cards/woo-settings', () => {
  it('requires a session and performance.giftcards.issue', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect(
      (
        await PUT(
          putReq('/api/admin/gift-cards/woo-settings?venueId=v1', {
            giftCardCategoryId: '42',
          }),
        )
      ).status,
    ).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await PUT(
      putReq('/api/admin/gift-cards/woo-settings?venueId=v1', {
        giftCardCategoryId: '42',
      }),
    )
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.guardAccess).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'performance.giftcards.issue',
    )
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })

  it('persists a trimmed category id + name for the scoped venue', async () => {
    const res = await PUT(
      putReq(
        '/api/admin/gift-cards/woo-settings?venueId=v2',
        { giftCardCategoryId: ' 42 ', giftCardCategoryName: '  Gift Cards  ' },
      ),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v2', deletedAt: null },
      select: { id: true },
    })
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v2' },
      data: { giftCardWooCategoryId: '42', giftCardWooCategoryName: 'Gift Cards' },
      select: { giftCardWooCategoryId: true, giftCardWooCategoryName: true },
    })
    expect(await res.json()).toEqual({
      venueId: 'v2',
      giftCardCategoryId: '42',
      giftCardCategoryName: 'Gift Cards',
    })
  })

  it('accepts a whole-number JSON id and a blank name (stored null)', async () => {
    const res = await PUT(
      putReq('/api/admin/gift-cards/woo-settings?venueId=v1', {
        giftCardCategoryId: 42,
        giftCardCategoryName: '   ',
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { giftCardWooCategoryId: '42', giftCardWooCategoryName: null },
      }),
    )
  })

  it.each(['', null])('unlinks and clears the name when the id is %j', async (id) => {
    const res = await PUT(
      putReq('/api/admin/gift-cards/woo-settings?venueId=v1', {
        giftCardCategoryId: id,
        giftCardCategoryName: 'GIFT CARDS',
      }),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { giftCardWooCategoryId: null, giftCardWooCategoryName: null },
      }),
    )
    expect(await res.json()).toEqual({
      venueId: 'v1',
      giftCardCategoryId: null,
      giftCardCategoryName: null,
    })
  })

  it.each([
    [{}, 'GIFT CARD CATEGORY ID IS REQUIRED'],
    [{ giftCardCategoryId: 'abc' }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [{ giftCardCategoryId: '12.5' }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [{ giftCardCategoryId: '-7' }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [{ giftCardCategoryId: '0' }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [{ giftCardCategoryId: 12.5 }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [{ giftCardCategoryId: true }, 'GIFT CARD CATEGORY ID MUST BE A WHOLE NUMBER'],
    [
      { giftCardCategoryId: '42', giftCardCategoryName: 99 },
      'GIFT CARD CATEGORY NAME MUST BE TEXT',
    ],
    [
      { giftCardCategoryId: '42', giftCardCategoryName: 'x'.repeat(101) },
      'GIFT CARD CATEGORY NAME MUST BE 100 CHARACTERS OR FEWER',
    ],
  ])('rejects invalid payload %j with 400 and writes nothing', async (body, expected) => {
    const res = await PUT(putReq('/api/admin/gift-cards/woo-settings?venueId=v1', body))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(expected)
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON with 400', async () => {
    const res = await PUT(rawPutReq('/api/admin/gift-cards/woo-settings?venueId=v1', '{oops'))
    expect(res.status).toBe(400)
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })

  it('refuses a single-venue manager naming a different venue (venue-locked)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1']))
    const res = await PUT(
      putReq('/api/admin/gift-cards/woo-settings', {
        venueId: 'v2',
        giftCardCategoryId: '42',
      }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })

  it('locks a manager to the active-venue cookie when no venue is named', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    const res = await PUT(
      putReq(
        '/api/admin/gift-cards/woo-settings',
        { giftCardCategoryId: '7', giftCardCategoryName: 'VOUCHERS' },
        'admin-active-venue=v2',
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2' } }),
    )
  })

  it('refuses ALL VENUES without a named venue (400 VENUE_REQUIRED)', async () => {
    const res = await PUT(
      putReq(
        '/api/admin/gift-cards/woo-settings',
        { giftCardCategoryId: '42' },
        'admin-active-venue=all',
      ),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing venue and never echoes internal errors', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(null)
    const missing = await PUT(
      putReq('/api/admin/gift-cards/woo-settings?venueId=v1', { giftCardCategoryId: '42' }),
    )
    expect(missing.status).toBe(404)
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()

    mocks.prisma.venue.findUnique.mockResolvedValueOnce({ id: 'v1' })
    mocks.prisma.venue.update.mockRejectedValueOnce(
      new Error('postgres://user:secret@host/db failed'),
    )
    const res = await PUT(
      putReq('/api/admin/gift-cards/woo-settings?venueId=v1', { giftCardCategoryId: '42' }),
    )
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.error).toBe('COULD NOT SAVE WOOCOMMERCE SETTINGS')
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})
