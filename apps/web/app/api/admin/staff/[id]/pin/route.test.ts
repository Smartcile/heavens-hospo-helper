import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, findFirst, venueFindMany, decryptSecret } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findFirst: vi.fn(),
  venueFindMany: vi.fn(),
  decryptSecret: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { staff: { findFirst }, venue: { findMany: venueFindMany } },
}))
vi.mock('@/lib/secret-encryption.server', () => ({ decryptSecret }))

import { GET } from './route'

vi.mock('@/lib/permissions', () => ({
  guardAccess: vi.fn(async (session: { user?: { role?: string } } | null) =>
    session?.user?.role === 'ADMIN'
      ? null
      : { status: session ? 403 : 401, json: async () => ({ error: session ? 'Forbidden' : 'Unauthorized' }) },
  ),
}))

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function req() {
  return new NextRequest('http://localhost/api/admin/staff/s1/pin')
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  findFirst.mockResolvedValue({ pin: 'bcrypt-hash', pinEncrypted: 'v1:encrypted' })
  venueFindMany.mockResolvedValue([
    { id: 'v2', isActive: true, deletedAt: null, sharingEnabled: true, sharingScopes: null },
  ])
  decryptSecret.mockReturnValue('1234')
})

describe('GET /api/admin/staff/[id]/pin', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 's1' } })).status).toBe(401)
  })

  it('is ADMIN only', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(403)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('is scoped to the venues the admin can access', async () => {
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 's1',
          deletedAt: null,
          OR: [
            { venueId: { in: ['v1', 'v2'] } },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1', 'v2'] },
                  deletedAt: null,
                  staff: { venueId: { in: ['v2'] } },
                },
              },
            },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1', 'v2'] },
                  deletedAt: null,
                  staff: { workProfile: 'ADMIN_ONLY' },
                },
              },
            },
          ],
        }),
      }),
    )
  })

  it('reveals the PIN without caching', async () => {
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pin: '1234' })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('404s a staff member outside the accessible venues', async () => {
    findFirst.mockResolvedValue(null)
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'NOT FOUND' })
  })

  it('404s a legacy hash-only PIN with a clear message', async () => {
    findFirst.mockResolvedValue({ pin: 'bcrypt-hash', pinEncrypted: null })
    decryptSecret.mockReturnValue(null)
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'SET A NEW PIN TO REVEAL' })
  })
})
