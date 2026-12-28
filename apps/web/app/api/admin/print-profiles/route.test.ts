import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    printProfile: {
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))

import { GET, POST } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function getRequest(query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/print-profiles${query}`, {
    headers: cookie ? { cookie } : undefined,
  })
}

function postRequest(body: unknown, query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/print-profiles${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

const PROFILE = {
  id: 'p1',
  venueId: 'v1',
  name: 'A5 VOUCHER',
  paper: 'A5',
  orientation: 'LANDSCAPE',
  marginMm: 8,
  stubRatio: 0.3,
  stubSide: 'LEFT',
  remainderKind: 'ADVERT',
  blocks: [],
  isDefault: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.printProfile.findMany.mockResolvedValue([PROFILE])
  mocks.prisma.printProfile.create.mockResolvedValue(PROFILE)
  mocks.prisma.printProfile.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('GET /api/admin/print-profiles', () => {
  it('requires a session and the view grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getRequest())).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(getRequest())
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 's1' }) }),
      expect.anything(),
      'performance.giftcards.view',
    )
  })

  it('lists live profiles for the scoped venue only', async () => {
    const res = await GET(getRequest('?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.printProfile.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    })
    expect((await res.json())[0].id).toBe('p1')
  })

  it('uses the active-venue cookie and refuses ALL VENUES', async () => {
    await GET(getRequest('', 'admin-active-venue=v2'))
    expect(mocks.prisma.printProfile.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )

    const all = await GET(getRequest('', 'admin-active-venue=all'))
    expect(all.status).toBe(400)
    expect((await all.json()).code).toBe('VENUE_REQUIRED')
  })
})

describe('POST /api/admin/print-profiles', () => {
  it('requires the issue grant', async () => {
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(postRequest({ name: 'A5' }))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.issue')
    expect(mocks.prisma.printProfile.create).not.toHaveBeenCalled()
  })

  it.each([
    [{}, 'NAME IS REQUIRED'],
    [{ name: 'A5', paper: 'A3' }, 'PAPER MUST BE'],
    [{ name: 'A5', stubRatio: 0.9 }, 'STUB RATIO MUST BE BETWEEN'],
    [{ name: 'A5', blocks: [{ type: 'VIDEO' }] }, 'UNKNOWN BLOCK TYPE'],
    [{ name: 'A5', blocks: [{ type: 'FIELD', key: 'card.secret' }] }, 'UNKNOWN FIELD KEY'],
    [{ name: 'A5', blocks: [{ type: 'TEXT', text: '{{nope}}' }] }, 'UNKNOWN TOKEN'],
  ])('rejects invalid payload %j with 422 and writes nothing', async (body, expected) => {
    const res = await POST(postRequest(body, '?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(expected)
    expect(mocks.prisma.printProfile.create).not.toHaveBeenCalled()
  })

  it('creates a profile with defaults and normalised blocks', async () => {
    const res = await POST(
      postRequest(
        {
          name: '  Winter A5  ',
          blocks: [{ type: 'TEXT', text: 'Hello {{card.number}}' }],
        },
        '?venueId=v1',
      ),
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.printProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        name: 'Winter A5',
        paper: 'A5',
        orientation: 'LANDSCAPE',
        marginMm: 8,
        stubRatio: 0.3,
        stubSide: 'LEFT',
        remainderKind: 'ADVERT',
        isDefault: false,
        blocks: [expect.objectContaining({ type: 'TEXT', text: 'Hello {{card.number}}' })],
      }),
    })
  })

  it('clears the previous default in a transaction when the new profile is default', async () => {
    await POST(postRequest({ name: 'New default', isDefault: true }, '?venueId=v1'))
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.printProfile.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, isDefault: true },
      data: { isDefault: false },
    })
    expect(mocks.prisma.printProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isDefault: true }),
    })
  })

  it('writes to the active-venue cookie venue', async () => {
    await POST(postRequest({ name: 'V2' }, '', 'admin-active-venue=v2'))
    expect(mocks.prisma.printProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ venueId: 'v2' }),
    })
  })
})
