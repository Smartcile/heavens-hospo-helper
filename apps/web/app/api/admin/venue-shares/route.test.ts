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
vi.mock('@/lib/permissions', () => ({ guardVenueSharingManage }))
vi.mock('@/lib/venue-sharing.server', () => ({
  buildVenueShareSummary,
  applyVenueShareAction,
  recordVenueShareEvent,
}))

import { GET, POST, PUT } from './route'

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
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

beforeEach(() => {
  vi.clearAllMocks()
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
        sharingScopes: { staff: true, products: false, rooms: true, woo: true, ivvy: true },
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
      data: { sharingScopes: { staff: true, products: false, rooms: true, woo: true, ivvy: true } },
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
