import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession } = vi.hoisted(() => ({
  prisma: {
    area: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    areaVenue: { findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    areaCombinationItem: { findMany: vi.fn(), updateMany: vi.fn() },
    calendarFeed: { findMany: vi.fn(), updateMany: vi.fn() },
    calendarEvent: { count: vi.fn(), updateMany: vi.fn() },
    weatherRule: { count: vi.fn(), updateMany: vi.fn() },
    booking: { count: vi.fn(), updateMany: vi.fn() },
    event: { count: vi.fn(), updateMany: vi.fn() },
    floorPlanSetup: { count: vi.fn(), updateMany: vi.fn() },
    floorPlan: { findFirst: vi.fn(), findMany: vi.fn() },
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    venueShareEvent: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from '@/app/api/admin/areas/[id]/transfer/route'
import { staffHasPermission } from '@/lib/permissions'

vi.mock('@/lib/permissions', async () => {
  const { NextResponse } = await import('next/server')
  const systemKey = (key?: string) =>
    String(key ?? '').startsWith('settings.') ||
    key === 'team.staff.purge' ||
    key === 'bookings.bookings.override'
  const allowed = (
    session: { user?: { role?: string } } | null | undefined,
    key?: string,
  ) => {
    if (!session) return false
    const role = session.user?.role
    if (role === 'ADMIN') return true
    if (role === 'MANAGER') return !systemKey(key)
    return false
  }
  const deny = (session: unknown) =>
    NextResponse.json(
      { error: session ? 'Forbidden' : 'Unauthorized' },
      { status: session ? 403 : 401 },
    )
  return {
    guardGlobalAccess: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    guardAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key) ? null : deny(session),
    ),
    sessionHasPermissionAnywhere: vi.fn(async (session: { user?: { role?: string } } | null, key?: string) =>
      allowed(session, key),
    ),
    staffHasPermission: vi.fn(async () => true),
    canAccess: vi.fn(async (session: { user?: { role?: string } } | null, _req: unknown, key?: string) =>
      allowed(session, key),
    ),
    canAccessAtVenue: vi.fn(async () => true),
    resolveAccess: (grants: string[], key: string) => grants.includes(key),
    effectiveGrants: vi.fn(async () => ({ grants: [] })),
    guardFtpManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage') ? null : deny(session),
    ),
    canManageFtp: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.integrations.manage'),
    ),
    canManageVenueSharing: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage'),
    ),
    guardVenueSharingManage: vi.fn(async (session: { user?: { role?: string } } | null) =>
      allowed(session, 'settings.sharing.manage') ? null : deny(session),
    ),
    sessionGrantedAreas: vi.fn(async () => []),
  }
})

const params = { params: { id: 'a1' } }

const ROOM = {
  id: 'a1',
  name: 'FUNCTION ROOM',
  venueId: 'v1',
  floorPlanId: null,
  ivvySpaceId: null,
}

const VENUES: Record<string, Record<string, unknown>> = {
  v1: {
    id: 'v1',
    name: 'VENUE ONE',
    isDemo: false,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
  },
  v2: {
    id: 'v2',
    name: 'VENUE TWO',
    isDemo: false,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
  },
  v3: {
    id: 'v3',
    name: 'VENUE THREE',
    isDemo: false,
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
  },
}

const ADMIN_SESSION = {
  user: {
    id: 'u1',
    name: 'ADMIN',
    role: 'ADMIN',
    venueId: 'v1',
    availableVenueIds: ['v1', 'v2', 'v3'],
  },
}

function getRequest(query = 'targetVenueId=v2'): NextRequest {
  return new NextRequest(`http://localhost/api/admin/areas/a1/transfer?${query}`)
}

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/areas/a1/transfer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function transactionImpl(arg: unknown): unknown {
  return typeof arg === 'function'
    ? (arg as (tx: typeof prisma) => unknown)(prisma)
    : Promise.all(arg as unknown[])
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN_SESSION)
  prisma.area.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
    if ('ivvySpaceId' in args.where) return null
    return ROOM
  })
  prisma.area.update.mockResolvedValue({})
  prisma.area.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.areaVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.areaVenue.upsert.mockResolvedValue({})
  prisma.areaCombinationItem.findMany.mockResolvedValue([])
  prisma.areaCombinationItem.updateMany.mockResolvedValue({ count: 1 })
  prisma.calendarFeed.findMany.mockResolvedValue([])
  prisma.calendarFeed.updateMany.mockResolvedValue({ count: 1 })
  prisma.calendarEvent.count.mockResolvedValue(0)
  prisma.calendarEvent.updateMany.mockResolvedValue({ count: 1 })
  prisma.weatherRule.count.mockResolvedValue(0)
  prisma.weatherRule.updateMany.mockResolvedValue({ count: 1 })
  prisma.booking.count.mockResolvedValue(0)
  prisma.booking.updateMany.mockResolvedValue({ count: 1 })
  prisma.event.count.mockResolvedValue(0)
  prisma.event.updateMany.mockResolvedValue({ count: 1 })
  prisma.floorPlanSetup.count.mockResolvedValue(0)
  prisma.floorPlanSetup.updateMany.mockResolvedValue({ count: 1 })
  prisma.floorPlan.findFirst.mockResolvedValue(null)
  prisma.floorPlan.findMany.mockResolvedValue([])
  prisma.venue.findFirst.mockImplementation(async (args: { where: { id: string } }) =>
    VENUES[args.where.id] ?? null,
  )
  prisma.venue.findMany.mockResolvedValue([])
  prisma.venueShareEvent.create.mockResolvedValue({})
  prisma.$transaction.mockImplementation(transactionImpl)
})

describe('GET /api/admin/areas/[id]/transfer (preview)', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(getRequest(), params)
    expect(res.status).toBe(401)
    expect(prisma.area.findFirst).not.toHaveBeenCalled()
  })

  it('is ADMIN-only — a MANAGER gets 403', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await GET(getRequest(), params)
    expect(res.status).toBe(403)
    expect(prisma.area.findFirst).not.toHaveBeenCalled()
  })

  it('400s without a target venue', async () => {
    const res = await GET(getRequest(''), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('TARGET VENUE IS REQUIRED')
  })

  it('returns the preview counts and summary', async () => {
    prisma.calendarFeed.findMany.mockResolvedValue([{ id: 'f1', floorPlanId: null }])
    prisma.calendarEvent.count.mockImplementation(
      async (args: { where: Record<string, unknown> }) => ('feedId' in args.where ? 3 : 1),
    )
    prisma.weatherRule.count.mockResolvedValue(1)
    prisma.booking.count.mockResolvedValue(2)
    prisma.event.count.mockResolvedValue(1)

    const res = await GET(getRequest(), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.plan.moves).toEqual({ feedIds: ['f1'], feeds: 1, importedEvents: 3, weatherRules: 1 })
    expect(body.plan.detaches).toEqual({ bookings: 2, beoEvents: 1, manualEvents: 1 })
    expect(body.plan.blockers).toEqual([])
    expect(body.plan.summary).toContain('TRANSFER FUNCTION ROOM FROM VENUE ONE TO VENUE TWO.')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('returns blockers for an iVvy conflict and clears them with clearIvvyMapping=1', async () => {
    prisma.area.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ('ivvySpaceId' in args.where) return { id: 'x1', name: 'BALLROOM', deletedAt: null }
      return { ...ROOM, ivvySpaceId: 5 }
    })

    const conflict = await GET(getRequest('targetVenueId=v2'), params)
    expect(conflict.status).toBe(200)
    const conflictBody = await conflict.json()
    expect(conflictBody.plan.blockers).toHaveLength(1)
    expect(conflictBody.plan.blockers[0].message).toBe(
      'SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE TWO',
    )
    expect(conflictBody.plan.ivvy.decision).toBe('CONFLICT')

    const cleared = await GET(getRequest('targetVenueId=v2&clearIvvyMapping=1'), params)
    expect(cleared.status).toBe(200)
    const clearedBody = await cleared.json()
    expect(clearedBody.plan.blockers).toEqual([])
    expect(clearedBody.plan.ivvy.decision).toBe('CLEAR')
  })
})

describe('POST /api/admin/areas/[id]/transfer', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(401)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires settings.sharing.manage — a manager without it gets 403', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', name: 'MANAGER', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
    })
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('ONLY A SHARING MANAGER CAN TRANSFER A ROOM')
    expect(prisma.area.findFirst).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('400s when the target venue is missing', async () => {
    const res = await POST(postRequest({}), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('TARGET VENUE IS REQUIRED')
    expect(prisma.area.findFirst).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted room', async () => {
    prisma.area.findFirst.mockResolvedValue(null)
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(404)
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('422s when the target equals the current owner', async () => {
    const res = await POST(postRequest({ targetVenueId: 'v1' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('TARGET VENUE MUST BE DIFFERENT FROM THE CURRENT OWNER')
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('403s a target outside the ADMIN session venues', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('VENUE NOT AVAILABLE TO THIS SESSION')
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('403s a source room venue outside the session venues', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.area.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ('ivvySpaceId' in args.where) return null
      return { ...ROOM, venueId: 'v2' }
    })
    const res = await POST(postRequest({ targetVenueId: 'v1' }), params)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('VENUE NOT AVAILABLE TO THIS SESSION')
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires the sharing key at both the source and target venues', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) => key === 'settings.sharing.manage' && venueId === 'v2',
    )
    const sourceDenied = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(sourceDenied.status).toBe(403)
    expect((await sourceDenied.json()).error).toBe(
      'ONLY A SHARING MANAGER CAN TRANSFER A ROOM',
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()

    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, venueId, key) => key === 'settings.sharing.manage' && venueId === 'v1',
    )
    const targetDenied = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(targetDenied.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('allows a system manager holding settings.system.manage at both venues', async () => {
    vi.mocked(staffHasPermission).mockImplementation(
      async (_staffId, _venueId, key) => key === 'settings.system.manage',
    )
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('422s an unknown or inactive target venue', async () => {
    prisma.venue.findFirst.mockResolvedValueOnce(null)
    const unknown = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(unknown.status).toBe(422)
    expect((await unknown.json()).error).toBe('TARGET VENUE IS UNKNOWN OR INACTIVE')

    prisma.venue.findFirst.mockResolvedValueOnce({ ...VENUES.v2, isActive: false })
    const inactive = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(inactive.status).toBe(422)
    expect((await inactive.json()).error).toBe('TARGET VENUE IS UNKNOWN OR INACTIVE')
  })

  it('409s an iVvy mapping conflict with no writes and no audit', async () => {
    prisma.area.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ('ivvySpaceId' in args.where) return { id: 'x1', name: 'BALLROOM', deletedAt: null }
      return { ...ROOM, ivvySpaceId: 5 }
    })

    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('SPACE #5 IS ALREADY MAPPED TO BALLROOM IN VENUE TWO')
    expect(body.blockers).toHaveLength(1)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.area.update).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('runs one transaction and writes the TRANSFER audit on success', async () => {
    const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.result).toMatchObject({
      roomId: 'a1',
      fromVenueId: 'v1',
      toVenueId: 'v2',
      keepSourceAsShare: false,
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { venueId: 'v2' },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scope: 'ROOMS',
        action: 'TRANSFER',
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        itemCount: 1,
        reason: 'ROOM TRANSFERRED: FUNCTION ROOM — FROM VENUE ONE TO VENUE TWO',
        actorId: 'u1',
        actorName: 'ADMIN',
      }),
    })
  })

  it('passes keepSourceAsShare and clearIvvyMapping through to the transaction', async () => {
    prisma.area.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ('ivvySpaceId' in args.where) {
        throw new Error('clearIvvyMapping must skip the conflict query')
      }
      return { ...ROOM, ivvySpaceId: 5 }
    })

    const res = await POST(
      postRequest({ targetVenueId: 'v2', keepSourceAsShare: true, clearIvvyMapping: true }),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.areaVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.areaVenue.upsert).toHaveBeenNthCalledWith(1, {
      where: { areaId_venueId: { areaId: 'a1', venueId: 'v1' } },
      update: { isOwner: false, deletedAt: null, isActive: true },
      create: { areaId: 'a1', venueId: 'v1', isOwner: false },
    })
    expect(prisma.area.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { venueId: 'v2', ivvySpaceId: null },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'TRANSFER',
        reason:
          'ROOM TRANSFERRED: FUNCTION ROOM — FROM VENUE ONE TO VENUE TWO (VENUE ONE KEPT AS SHARED VENUE)',
      }),
    })
  })

  it('does not write the audit when the transaction throws', async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error('boom'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await POST(postRequest({ targetVenueId: 'v2' }), params)
      expect(res.status).toBe(500)
      expect((await res.json()).error).toBe('TRANSFER FAILED')
      expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})
