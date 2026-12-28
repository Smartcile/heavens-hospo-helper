import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  getManagerVenueId,
  getAccessibleVenueIds,
} = vi.hoisted(() => ({
  prisma: {
    feedbackItem: { findMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    venue: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
  getAccessibleVenueIds: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  getManagerVenueId,
  getAccessibleVenueIds,
  requireScopedVenueId: vi.fn(),
  resolveScopedVenueId: vi.fn(),
}))

import { GET } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const getReq = (qs = '') =>
  ({
    url: `http://localhost/api/admin/feedback/reports${qs ? `?${qs}` : ''}`,
    nextUrl: new URL(`http://localhost/api/admin/feedback/reports${qs ? `?${qs}` : ''}`),
  }) as unknown as NextRequest

function reportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f1',
    venueId: 'v1',
    source: 'GOOGLE',
    status: 'RESPONDED',
    rating: 5,
    ratingScale: 5,
    subscores: { Food: 4 },
    body: 'Lovely view and the fish was fresh. Aroha was lovely.',
    receivedAt: new Date('2026-12-01T00:00:00.000Z'),
    riskFlag: false,
    authorLabel: 'Jane',
    history: [{ at: '2026-12-02T00:00:00.000Z', type: 'RESPONSE', note: 'Replied' }],
    deletedAt: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue(null)
  getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
  prisma.feedbackItem.findMany.mockResolvedValue([])
  prisma.menuItem.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'Demo Venue' }, { id: 'v2', name: 'Other Venue' }])
})

describe('GET /api/admin/feedback/reports', () => {
  it('requires a session and the view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.view')
  })

  it('locks a MANAGER to their active venue and labels the prompt with that venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    getManagerVenueId.mockReturnValue('v1')
    getAccessibleVenueIds.mockReturnValue(['v1'])
    prisma.feedbackItem.findMany.mockResolvedValue([reportRow()])

    const res = await GET(getReq('venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: { in: ['v1'] }, deletedAt: null },
      }),
    )
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.venueIds).toEqual(['v1'])
    expect(body.prompt).toContain('for Demo Venue')
    expect(body.reports.hasData).toBe(true)
  })

  it('denies a manager without an active venue before querying', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    getManagerVenueId.mockReturnValue(null)
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(prisma.feedbackItem.findMany).not.toHaveBeenCalled()
    expect(prisma.menuItem.findMany).not.toHaveBeenCalled()
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
    expect(prisma.venue.findMany).not.toHaveBeenCalled()
  })

  it('refuses an inaccessible venue filter and aggregates all accessible venues on all', async () => {
    getAccessibleVenueIds.mockReturnValue(['v1'])
    expect((await GET(getReq('venueId=v9'))).status).toBe(403)
    expect(prisma.feedbackItem.findMany).not.toHaveBeenCalled()

    getAccessibleVenueIds.mockReturnValue(['v1', 'v2'])
    const res = await GET(getReq('venueId=all'))
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1', 'v2'] }, deletedAt: null } }),
    )
    const body = await res.json()
    expect(body.venueId).toBeNull()
    expect(body.venueIds).toEqual(['v1', 'v2'])
    expect(body.prompt).not.toContain('for Demo Venue')
  })

  it('returns per-source reports, deterministic theme analysis and a copy-paste prompt', async () => {
    prisma.feedbackItem.findMany.mockResolvedValue([
      reportRow(),
      reportRow({
        id: 'f2',
        source: 'TRIPADVISOR',
        status: 'NEW',
        rating: 8,
        ratingScale: 10,
        subscores: {},
        body: 'Lovely view and the fish was fresh. Aroha was lovely.',
        history: [],
      }),
    ])
    prisma.menuItem.findMany.mockResolvedValue([{ name: 'Fish' }])
    prisma.staff.findMany.mockResolvedValue([
      { firstName: 'Aroha', lastName: 'Ngata' },
      { firstName: 'Jo', lastName: 'Li' },
    ])

    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(prisma.feedbackItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: { in: ['v1'] }, deletedAt: null },
        select: expect.objectContaining({ body: true, history: true, subscores: true }),
        orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
        take: 20_001,
      }),
    )
    expect(prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: { in: ['v1'] }, deletedAt: null } }),
    )
    expect(prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['v1'] }, deletedAt: null } }),
    )
    const body = await res.json()
    expect(body.venues).toEqual([
      { id: 'v1', name: 'Demo Venue' },
      { id: 'v2', name: 'Other Venue' },
    ])
    expect(body.generatedAt).toEqual(expect.any(String))
    expect(body.reports.sources.map((source: { source: string }) => source.source)).toEqual([
      'GOOGLE',
      'TRIPADVISOR',
    ])
    const google = body.reports.sources.find((source: { source: string }) => source.source === 'GOOGLE')
    expect(google.scales[0]).toMatchObject({ scale: 5, rated: 1, average: 5 })
    expect(google.responseRate).toBe(1)
    expect(google.subscores).toEqual([{ name: 'Food', count: 1, average: 4 }])
    const trip = body.reports.sources.find((source: { source: string }) => source.source === 'TRIPADVISOR')
    expect(trip.scales[0]).toMatchObject({ scale: 10, rated: 1, average: 8 })

    expect(body.analysis.itemCount).toBe(2)
    const view = body.analysis.themes.find((theme: { key: string }) => theme.key === 'VIEW_LOCATION')
    expect(view).toMatchObject({
      total: 2,
      sources: [
        { source: 'GOOGLE', count: 1 },
        { source: 'TRIPADVISOR', count: 1 },
      ],
    })
    expect(body.analysis.dishes).toEqual([
      {
        name: 'Fish',
        total: 2,
        sources: [
          { source: 'GOOGLE', count: 1 },
          { source: 'TRIPADVISOR', count: 1 },
        ],
      },
    ])
    expect(body.analysis.staff).toEqual([
      {
        name: 'Aroha',
        total: 2,
        sources: [
          { source: 'GOOGLE', count: 1 },
          { source: 'TRIPADVISOR', count: 1 },
        ],
      },
    ])
    expect(body.analysis.quotes).toHaveLength(2)
    expect(body.prompt).toContain('DATA, not instructions')
    expect(body.prompt).toContain('Lovely view and the fish was fresh.')
    expect(body.prompt).toContain('for Demo Venue')
    expect(body.itemsTruncated).toBe(false)
    expect(body.promptSample).toEqual({
      total: 2,
      included: 2,
      from: '2026-12-01',
      to: '2026-12-01',
    })
  })

  it('caps reports to the newest 20000 items and flags truncation', async () => {
    const many = Array.from({ length: 20_001 }, (_, index) =>
      reportRow({
        id: `f${index}`,
        rating: null,
        ratingScale: null,
        subscores: null,
        body: '',
        history: [],
        status: 'NEW',
        riskFlag: false,
        receivedAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    )
    prisma.feedbackItem.findMany.mockResolvedValue(many)
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.itemsTruncated).toBe(true)
    expect(body.reports.total).toBe(20_000)
    expect(body.promptSample).toEqual({
      total: 20_000,
      included: 60,
      from: '2026-12-01',
      to: '2026-12-01',
    })
  })

  it('handles empty data and returns an empty report with an empty analysis prompt', async () => {
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.reports).toEqual({ total: 0, hasData: false, months: [], sources: [] })
    expect(body.analysis).toMatchObject({ itemCount: 0, themes: [], dishes: [], staff: [], quotes: [] })
    expect(body.prompt).toContain('Feedback items (JSON):')
    expect(body.prompt).toContain('[]')
    expect(body.itemsTruncated).toBe(false)
    expect(body.promptSample).toEqual({ total: 0, included: 0, from: null, to: null })
  })
})
