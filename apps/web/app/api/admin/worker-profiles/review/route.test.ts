import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  resolveScopedVenueId: mocks.resolveScopedVenueId,
  requireScopedVenueId: mocks.requireScopedVenueId,
}))

import { GET, POST } from './route'
import { WORKER_PERMISSION_KEYS } from '@/lib/worker-permissions/registry'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

const getReq = (url = 'http://localhost/api/admin/worker-profiles/review?venueId=v1') =>
  new NextRequest(url)
const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/worker-profiles/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  mocks.prisma.venue.findUnique.mockResolvedValue({
    id: 'v1',
    deletedAt: null,
    workerPermissionsReviewedKeys: [],
  })
  mocks.prisma.venue.update.mockResolvedValue({})
})

describe('GET /api/admin/worker-profiles/review', () => {
  it('requires a session and the team.staff.access grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq())).status).toBe(401)

    mocks.getServerSession.mockResolvedValueOnce(MANAGER)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(MANAGER, expect.anything(), 'team.staff.access')
  })

  it('returns the per-venue unreviewed diff', async () => {
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.currentKeys).toEqual(WORKER_PERMISSION_KEYS)
    expect(body.unreviewedKeys).toEqual(WORKER_PERMISSION_KEYS)
    expect(body.allReviewed).toBe(false)
  })

  it('returns an empty unreviewed list once the venue marked every key reviewed', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValue({
      id: 'v1',
      deletedAt: null,
      workerPermissionsReviewedKeys: [...WORKER_PERMISSION_KEYS],
    })
    const res = await GET(getReq())
    const body = await res.json()
    expect(body.unreviewedKeys).toEqual([])
    expect(body.allReviewed).toBe(true)
  })

  it('404s a missing venue and 403s a venue scope refusal', async () => {
    mocks.resolveScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await GET(getReq())).status).toBe(403)

    mocks.prisma.venue.findUnique.mockResolvedValueOnce(null)
    expect((await GET(getReq())).status).toBe(404)
  })
})

describe('POST /api/admin/worker-profiles/review', () => {
  it('checks the session, grant and venue lock', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(401)

    mocks.getServerSession.mockResolvedValueOnce(ADMIN)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(403)

    mocks.requireScopedVenueId.mockReturnValueOnce({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ venueId: 'v9' }))).status).toBe(403)
  })

  it('persists the full current key set and returns the cleared review state', async () => {
    const res = await POST(postReq({ venueId: 'v1' }))
    expect(res.status).toBe(200)
    expect(mocks.prisma.venue.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { workerPermissionsReviewedKeys: [...WORKER_PERMISSION_KEYS] },
    })
    expect(await res.json()).toMatchObject({ unreviewedKeys: [], allReviewed: true })
  })

  it('rejects an unknown venue', async () => {
    mocks.prisma.venue.findUnique.mockResolvedValueOnce(null)
    expect((await POST(postReq({ venueId: 'v1' }))).status).toBe(400)
    expect(mocks.prisma.venue.update).not.toHaveBeenCalled()
  })
})
