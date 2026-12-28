import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  prisma: {
    guideAreaLink: { findMany: vi.fn(), upsert: vi.fn() },
    guide: { findMany: vi.fn(), findFirst: vi.fn() },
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

import { GET, POST } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function getReq(path: string, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'GET',
    ...(cookie ? { headers: { cookie } } : {}),
  })
}

function postReq(path: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

const LINK_ROW = {
  id: 'link-1',
  venueId: 'A',
  guideId: 'g1',
  area: 'GIFT_CARDS',
  createdAt: new Date('2026-12-22T00:00:00.000Z'),
  guide: {
    id: 'g1',
    title: 'SELLING GIFT CARDS',
    status: 'PUBLISHED',
    guideType: 'HOW_TO',
    description: 'How to sell a card',
    updatedAt: new Date('2026-12-21T00:00:00.000Z'),
    deletedAt: null,
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccess.mockResolvedValue(true)
  mocks.prisma.guideAreaLink.findMany.mockResolvedValue([LINK_ROW])
  mocks.prisma.guide.findMany.mockResolvedValue([
    { id: 'g2', title: 'GIFT CARD REFUNDS', status: 'DRAFT', guideType: 'FAQ' },
  ])
  mocks.prisma.guide.findFirst.mockResolvedValue({
    id: 'g2',
    title: 'GIFT CARD REFUNDS',
    status: 'DRAFT',
    guideType: 'FAQ',
    description: null,
  })
  mocks.prisma.guideAreaLink.upsert.mockResolvedValue({
    id: 'link-2',
    createdAt: new Date('2026-12-22T01:00:00.000Z'),
  })
})

describe('GET /api/admin/gift-cards/guides (#568 Phase 1)', () => {
  it('requires a session and training.playbook.view', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('/api/admin/gift-cards/guides'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await GET(getReq('/api/admin/gift-cards/guides'))
    expect(denied.status).toBe(403)
    expect(denied.headers.get('Cache-Control')).toBe('no-store')
    expect(mocks.prisma.guideAreaLink.findMany).not.toHaveBeenCalled()
  })

  it('lists linked guides and available same-venue guides, reporting canEdit', async () => {
    const res = await GET(getReq('/api/admin/gift-cards/guides?venueId=B'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(mocks.prisma.guideAreaLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'B', area: 'GIFT_CARDS' },
      }),
    )
    expect(mocks.prisma.guide.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'B', deletedAt: null, id: { notIn: ['g1'] } },
      }),
    )
    expect(mocks.canAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'training.playbook.edit')
    expect(body).toMatchObject({
      venueId: 'B',
      canEdit: true,
      guides: [
        {
          linkId: 'link-1',
          guideId: 'g1',
          title: 'SELLING GIFT CARDS',
          status: 'PUBLISHED',
          guideType: 'HOW_TO',
          description: 'How to sell a card',
        },
      ],
      availableGuides: [
        { id: 'g2', title: 'GIFT CARD REFUNDS', status: 'DRAFT', guideType: 'FAQ' },
      ],
    })
  })

  it('locks a single-venue manager to their effective venue even when another venue is requested', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    const res = await GET(
      getReq('/api/admin/gift-cards/guides?venueId=B', 'admin-active-venue=A'),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.guideAreaLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'A', area: 'GIFT_CARDS' } }),
    )
  })

  it('drops links whose guide was soft-deleted and reports canEdit false without edit grant', async () => {
    mocks.canAccess.mockResolvedValue(false)
    mocks.prisma.guideAreaLink.findMany.mockResolvedValue([
      { ...LINK_ROW, guide: { ...LINK_ROW.guide, deletedAt: new Date() } },
    ])
    const res = await GET(getReq('/api/admin/gift-cards/guides'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(false)
    expect(body.guides).toEqual([])
  })
})

describe('POST /api/admin/gift-cards/guides (#568 Phase 1)', () => {
  it('requires training.playbook.edit', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect(
      (await POST(postReq('/api/admin/gift-cards/guides', { guideId: 'g2' }))).status,
    ).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await POST(postReq('/api/admin/gift-cards/guides', { guideId: 'g2' }))
    expect(denied.status).toBe(403)
    expect(mocks.prisma.guideAreaLink.upsert).not.toHaveBeenCalled()
  })

  it('attaches a same-venue guide idempotently with the unique area key', async () => {
    const res = await POST(
      postReq('/api/admin/gift-cards/guides', { guideId: 'g2', venueId: 'B' }),
    )
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(mocks.prisma.guide.findFirst).toHaveBeenCalledWith({
      where: { id: 'g2', venueId: 'B', deletedAt: null },
      select: { id: true, title: true, status: true, guideType: true, description: true },
    })
    expect(mocks.prisma.guideAreaLink.upsert).toHaveBeenCalledWith({
      where: {
        venueId_guideId_area: { venueId: 'B', guideId: 'g2', area: 'GIFT_CARDS' },
      },
      create: { venueId: 'B', guideId: 'g2', area: 'GIFT_CARDS' },
      update: {},
      select: { id: true, createdAt: true },
    })
    expect(body).toMatchObject({
      success: true,
      link: { linkId: 'link-2', guideId: 'g2', title: 'GIFT CARD REFUNDS', status: 'DRAFT' },
    })
  })

  it('never attaches a missing or foreign-venue guide', async () => {
    mocks.prisma.guide.findFirst.mockResolvedValue(null)
    const res = await POST(
      postReq('/api/admin/gift-cards/guides', { guideId: 'foreign', venueId: 'B' }),
    )
    expect(res.status).toBe(404)
    expect(mocks.prisma.guideAreaLink.upsert).not.toHaveBeenCalled()
  })

  it('rejects a blank guide id', async () => {
    const res = await POST(postReq('/api/admin/gift-cards/guides', { guideId: '  ' }))
    expect(res.status).toBe(400)
    expect(mocks.prisma.guideAreaLink.upsert).not.toHaveBeenCalled()
  })

  it('refuses a single-venue manager naming a different venue (venue-locked)', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    const res = await POST(
      postReq('/api/admin/gift-cards/guides', { guideId: 'g2', venueId: 'B' }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.guideAreaLink.upsert).not.toHaveBeenCalled()
  })
})
