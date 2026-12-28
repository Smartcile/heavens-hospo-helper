import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getServerSession, guardAccess, canAccess, resolveScopedVenueId, requireScopedVenueId } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId, requireScopedVenueId }))
vi.mock('@/lib/venue-guard.server', () => ({
  venueScopeErrorResponse: (error: string) =>
    ({ status: error === 'VENUE_REQUIRED' ? 400 : 403, json: async () => ({ error }) }) as unknown as Response,
}))

import { GET, PUT } from './route'

function getReq(url = 'http://localhost/api/admin/notices/settings?venueId=v1') {
  return {
    nextUrl: new URL(url),
    cookies: { get: () => undefined },
  }
}

function putReq(body: unknown) {
  return {
    nextUrl: new URL('http://localhost/api/admin/notices/settings'),
    cookies: { get: () => undefined },
    json: async () => body,
  }
}

const adminSession = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(adminSession)
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({
    id: 'v1',
    name: 'THE VENUE',
    noticeResponseVisibility: null,
    deletedAt: null,
  })
  prisma.venue.update.mockResolvedValue({})
})

describe('GET /api/admin/notices/settings', () => {
  it('401s without a session', async () => {
    getServerSession.mockResolvedValueOnce(null)
    const res = await GET(getReq() as never)
    expect(res.status).toBe(401)
  })

  it('returns the parsed defaults when the venue has never saved a setting', async () => {
    const res = await GET(getReq() as never)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data).toMatchObject({ venueId: 'v1', venueName: 'THE VENUE', canEdit: true })
    expect(data.visibility).toEqual({
      noticeAcks: { ADMIN: true, MANAGER: true, STAFF: false },
      staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: false },
    })
  })

  it('normalises a stored partial value and forces ADMIN on', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      id: 'v1',
      name: 'THE VENUE',
      noticeResponseVisibility: { noticeAcks: { STAFF: true, ADMIN: false } },
      deletedAt: null,
    })
    const data = await (await GET(getReq() as never)).json()
    expect(data.visibility.noticeAcks).toEqual({ ADMIN: true, MANAGER: true, STAFF: true })
    expect(data.visibility.staffEventRsvps).toEqual({ ADMIN: true, MANAGER: true, STAFF: false })
  })

  it('reports canEdit from the post grant', async () => {
    canAccess.mockResolvedValue(false)
    const data = await (await GET(getReq() as never)).json()
    expect(data.canEdit).toBe(false)
  })

  it('404s when the venue does not exist', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce(null)
    expect((await GET(getReq() as never)).status).toBe(404)
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'vm', availableVenueIds: ['vm', 'v2'] },
    })
    resolveScopedVenueId.mockReturnValueOnce({ venueId: 'vm' })
    await GET(getReq('http://localhost/api/admin/notices/settings?venueId=v2') as never)
    expect(prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'vm' } }),
    )
  })

  it('passes through the view guard denial', async () => {
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }) as never)
    const res = await GET(getReq() as never)
    expect(res.status).toBe(403)
    expect(prisma.venue.findUnique).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/notices/settings', () => {
  it('saves the merged defaults and forces ADMIN on', async () => {
    const res = await PUT(
      putReq({
        venueId: 'v1',
        noticeAcks: { MANAGER: false, STAFF: true, ADMIN: false },
        staffEventRsvps: { STAFF: true },
      }) as never,
    )
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: {
        noticeResponseVisibility: {
          noticeAcks: { ADMIN: true, MANAGER: false, STAFF: true },
          staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: true },
        },
      },
    })
  })

  it('accepts a nested visibility object', async () => {
    await PUT(putReq({ venueId: 'v1', visibility: { noticeAcks: { STAFF: true } } }) as never)
    expect(prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          noticeResponseVisibility: {
            noticeAcks: { ADMIN: true, MANAGER: true, STAFF: true },
            staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: false },
          },
        },
      }),
    )
  })

  it('forces a manager to their own venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'vm', availableVenueIds: ['vm', 'v2'] },
    })
    requireScopedVenueId.mockReturnValueOnce({ venueId: 'vm' })
    await PUT(putReq({ venueId: 'v2', noticeAcks: { STAFF: true } }) as never)
    expect(prisma.venue.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'vm' } }),
    )
  })

  it('requires the post guard', async () => {
    guardAccess.mockResolvedValueOnce(new Response(null, { status: 403 }) as never)
    const res = await PUT(putReq({ venueId: 'v1' }) as never)
    expect(res.status).toBe(403)
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })

  it('rejects a sparse body instead of resetting the defaults', async () => {
    const res = await PUT(putReq({ venueId: 'v1' }) as never)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('VISIBILITY IS REQUIRED')
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })

  it('rejects an unknown body', async () => {
    const res = await PUT(putReq({ venueId: 'v1', somethingElse: true }) as never)
    expect(res.status).toBe(400)
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })

  it('404s when the venue does not exist', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce(null)
    const res = await PUT(putReq({ venueId: 'v1', noticeAcks: { STAFF: true } }) as never)
    expect(res.status).toBe(404)
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })
})
