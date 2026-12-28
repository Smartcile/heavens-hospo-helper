import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  guardVenueSharingManage,
  buildVenueShareSummary,
  applyVenueShareAction,
  recordVenueShareEvent,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardVenueSharingManage: vi.fn(),
  buildVenueShareSummary: vi.fn(),
  applyVenueShareAction: vi.fn(),
  recordVenueShareEvent: vi.fn(),
  prisma: { venue: { update: vi.fn(), findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { InputJsonValue: {} } }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardVenueSharingManage }))
vi.mock('@/lib/venue-sharing.server', () => ({
  buildVenueShareSummary,
  applyVenueShareAction,
  recordVenueShareEvent,
}))

import { GET, POST, PUT } from './route'
import { staffHasPermission } from '@/lib/permissions'

const SUMMARY = { venueId: 'v1', venueName: 'ONE', outgoing: [], incoming: [], audit: [] }

function req(method: string, body: unknown = {}) {
  return {
    method,
    headers: new Headers({ 'content-type': 'application/json' }),
    cookies: { get: () => undefined },
    nextUrl: new URL('http://localhost/api/admin/venue-shares'),
    json: async () => body,
  } as unknown as NextRequest
}

const ADMIN = {
  user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue(ADMIN)
  guardVenueSharingManage.mockResolvedValue(null)
  buildVenueShareSummary.mockResolvedValue(SUMMARY)
  prisma.venue.update.mockResolvedValue({})
  prisma.venue.findUnique.mockResolvedValue({
    sharingEnabled: true,
    sharingScopes: null,
  })
  recordVenueShareEvent.mockResolvedValue(undefined)
})

describe('/api/admin/venue-shares', () => {
  it('returns the summary for the scoped venue', async () => {
    const res = await GET(req('GET', {}) as NextRequest)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(SUMMARY)
  })

  it('refuses a target venue where the caller lacks settings.sharing.manage', async () => {
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    getServerSession.mockResolvedValue(ADMIN)
    const res = await PUT(req('PUT', { venueId: 'v2', sharingEnabled: true }) as NextRequest)
    expect(res.status).toBe(403)
    expect(prisma.venue.update).not.toHaveBeenCalled()
  })

  it('refuses a restricted / non sharing manager', async () => {
    guardVenueSharingManage.mockResolvedValue(
      Response.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const res = await GET(req('GET', {}) as NextRequest)
    expect(res.status).toBe(403)
  })

  it('refuses a manager naming another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const request = req('GET', {})
    ;(request as unknown as { nextUrl: URL }).nextUrl = new URL(
      'http://localhost/api/admin/venue-shares?venueId=v2',
    )
    const res = await GET(request as NextRequest)
    expect(res.status).toBe(403)
    expect(buildVenueShareSummary).not.toHaveBeenCalled()
  })

  it('saves the master gate and normalised scopes and audits the scope change', async () => {
    const res = await PUT(req('PUT', { sharingEnabled: true, scopes: { products: false } }) as NextRequest)
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: {
        sharingEnabled: true,
        sharingScopes: {
          staff: true,
          products: false,
          rooms: true,
          woo: true,
          ivvy: true,
          swiftpos: false,
          ftp: false,
          location: false,
        },
      },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledTimes(1)
    expect(recordVenueShareEvent).toHaveBeenCalledWith({
      sourceVenueId: 'v1',
      targetVenueId: 'v1',
      scope: 'PRODUCTS',
      action: 'SCOPE',
      itemCount: 0,
      reason: 'PRODUCTS OFF',
      session: ADMIN,
    })
  })

  it('a master-only save leaves the stored scopes untouched and audits MASTER', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: false, sharingScopes: null })
    const res = await PUT(req('PUT', { sharingEnabled: true }) as NextRequest)
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { sharingEnabled: true },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledTimes(1)
    expect(recordVenueShareEvent).toHaveBeenCalledWith({
      sourceVenueId: 'v1',
      targetVenueId: 'v1',
      scope: 'MASTER',
      action: 'SCOPE',
      itemCount: 0,
      reason: 'MASTER SHARING ON',
      session: ADMIN,
    })
  })

  it('a scopes-only save leaves the master gate untouched and never audits MASTER (#352)', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: true, sharingScopes: null })
    const res = await PUT(req('PUT', { venueId: 'v1', scopes: { products: false } }) as NextRequest)
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: {
        sharingScopes: {
          staff: true,
          products: false,
          rooms: true,
          woo: true,
          ivvy: true,
          swiftpos: false,
          ftp: false,
          location: false,
        },
      },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledTimes(1)
    expect(recordVenueShareEvent).toHaveBeenCalledWith({
      sourceVenueId: 'v1',
      targetVenueId: 'v1',
      scope: 'PRODUCTS',
      action: 'SCOPE',
      itemCount: 0,
      reason: 'PRODUCTS OFF',
      session: ADMIN,
    })
    expect(recordVenueShareEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'MASTER' }),
    )
  })

  it('turning the FTP scope on saves scopes including ftp and audits FTP ON (#424)', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: true, sharingScopes: null })
    const res = await PUT(req('PUT', { venueId: 'v1', scopes: { ftp: true } }) as NextRequest)
    expect(res.status).toBe(200)
    const data = prisma.venue.update.mock.calls[0]?.[0]?.data as {
      sharingScopes?: Record<string, boolean>
    }
    expect(data.sharingScopes).toMatchObject({ ftp: true, swiftpos: false, location: false })
    expect(recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'FTP', action: 'SCOPE', reason: 'FTP ON' }),
    )
  })

  it('an explicit false still disables sharing and audits MASTER only', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: true, sharingScopes: null })
    const res = await PUT(req('PUT', { venueId: 'v1', sharingEnabled: false }) as NextRequest)
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { sharingEnabled: false },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledTimes(1)
    expect(recordVenueShareEvent).toHaveBeenCalledWith({
      sourceVenueId: 'v1',
      targetVenueId: 'v1',
      scope: 'MASTER',
      action: 'SCOPE',
      itemCount: 0,
      reason: 'MASTER SHARING OFF',
      session: ADMIN,
    })
  })

  it('an explicit true still enables sharing on a disabled venue', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: false, sharingScopes: null })
    const res = await PUT(req('PUT', { venueId: 'v1', sharingEnabled: true }) as NextRequest)
    expect(res.status).toBe(200)
    expect(prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { sharingEnabled: true },
    })
    expect(recordVenueShareEvent).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'MASTER', reason: 'MASTER SHARING ON' }),
    )
  })

  it('a scopes-only save with no changed switch writes no audit row', async () => {
    prisma.venue.findUnique.mockResolvedValue({ sharingEnabled: true, sharingScopes: null })
    const res = await PUT(req('PUT', { venueId: 'v1', scopes: { products: true } }) as NextRequest)
    expect(res.status).toBe(200)
    expect(recordVenueShareEvent).not.toHaveBeenCalled()
  })

  it('rejects an invalid share action before touching the data', async () => {
    const res = await POST(req('POST', { direction: 'SIDEWAYS', scope: 'PRODUCTS' }) as NextRequest)
    expect(res.status).toBe(422)
    expect(applyVenueShareAction).not.toHaveBeenCalled()
  })

  it('rejects a share action without a target venue', async () => {
    const res = await POST(
      req('POST', { direction: 'OUTGOING', scope: 'PRODUCTS', action: 'REVOKE' }) as NextRequest,
    )
    expect(res.status).toBe(422)
    expect(applyVenueShareAction).not.toHaveBeenCalled()
  })

  it('delegates an INCOMING mute for a receiver-only manager (#350)', async () => {
    // The source venue is NOT in this manager's available venues: only the
    // acting venue must be theirs, and the route must not gate on the source.
    getServerSession.mockResolvedValue({
      user: { id: 'm2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    applyVenueShareAction.mockResolvedValue({ ok: true, action: 'MUTE', scope: 'PRODUCTS', itemCount: 2 })
    const res = await POST(
      req('POST', {
        venueId: 'v1',
        direction: 'INCOMING',
        scope: 'PRODUCTS',
        otherVenueId: 'v2',
        action: 'MUTE',
      }) as NextRequest,
    )
    expect(res.status).toBe(200)
    expect(applyVenueShareAction).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', direction: 'INCOMING', otherVenueId: 'v2', action: 'MUTE' }),
    )
  })

  it('surfaces the helper error status for a refused action', async () => {
    applyVenueShareAction.mockResolvedValue({ ok: false, status: 404, error: 'VENUE NOT FOUND' })
    const res = await POST(
      req('POST', {
        venueId: 'v1',
        direction: 'OUTGOING',
        scope: 'PRODUCTS',
        otherVenueId: 'missing',
        action: 'REVOKE',
      }) as NextRequest,
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'VENUE NOT FOUND' })
  })

  it('delegates a valid revoke and returns the refreshed summary', async () => {
    applyVenueShareAction.mockResolvedValue({ ok: true, action: 'REVOKE', scope: 'PRODUCTS', itemCount: 2 })
    const res = await POST(
      req('POST', {
        direction: 'OUTGOING',
        scope: 'PRODUCTS',
        otherVenueId: 'v2',
        action: 'REVOKE',
      }) as NextRequest,
    )
    expect(res.status).toBe(200)
    expect(applyVenueShareAction).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: 'v1', direction: 'OUTGOING', scope: 'PRODUCTS', otherVenueId: 'v2' }),
    )
    expect(await res.json()).toMatchObject({ ok: true, summary: SUMMARY })
  })
})
