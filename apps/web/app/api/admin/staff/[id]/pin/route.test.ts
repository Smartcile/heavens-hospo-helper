import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, findFirst, venueFindMany, decryptSecret, staffHasPermission } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findFirst: vi.fn(),
  venueFindMany: vi.fn(),
  decryptSecret: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { staff: { findFirst }, venue: { findMany: venueFindMany } },
}))
vi.mock('@/lib/secret-encryption.server', () => ({ decryptSecret }))

import { GET } from './route'

vi.mock('@/lib/permissions', () => ({ staffHasPermission }))

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function req() {
  return new NextRequest('http://localhost/api/admin/staff/s1/pin')
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  staffHasPermission.mockResolvedValue(true)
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

  it('requires team.staff.access at the acting venue', async () => {
    staffHasPermission.mockResolvedValue(false)
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(403)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('scopes the target to the venue where the grant was checked', async () => {
    const res = await GET(req(), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v1', 'team.staff.access')
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 's1',
          deletedAt: null,
          OR: [
            { venueId: { in: ['v1'] } },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1'] },
                  deletedAt: null,
                  staff: { venueId: { in: ['v2'] } },
                },
              },
            },
            {
              staffVenues: {
                some: {
                  venueId: { in: ['v1'] },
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

  it('checks the active cookie venue and scopes targets to it', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/admin/staff/s1/pin', {
        headers: { cookie: 'admin-active-venue=v2' },
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(200)
    expect(staffHasPermission).toHaveBeenCalledWith('u1', 'v2', 'team.staff.access')
    const where = findFirst.mock.calls[0][0].where
    expect(where.OR[0]).toEqual({ venueId: { in: ['v2'] } })
  })

  it('refuses when the grant exists only at another venue', async () => {
    staffHasPermission.mockImplementation(async (_id: string, venueId: string) => venueId === 'v1')
    const res = await GET(
      new NextRequest('http://localhost/api/admin/staff/s1/pin', {
        headers: { cookie: 'admin-active-venue=v2' },
      }),
      { params: { id: 's1' } },
    )
    expect(res.status).toBe(403)
    expect(findFirst).not.toHaveBeenCalled()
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
