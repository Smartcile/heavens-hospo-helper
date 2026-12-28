import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, prisma, readFile } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  prisma: { deliveryCapture: { findFirst: vi.fn() } },
  readFile: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/upload-image.server', () => ({ compressImage: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  storageRoot: () => '/uploads',
  resolveWithinRoot: (root: string, rel: string) => `${root}/${rel}`,
}))
vi.mock('node:fs/promises', () => ({ readFile, mkdir: vi.fn(), writeFile: vi.fn() }))

import { GET } from './route'

const params = (index: string) => ({ params: { id: 'c1', index } })

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.deliveryCapture.findFirst.mockResolvedValue({
    photoUrls: ['delivery-captures/v1/2026-12-15/page-1.png'],
  })
  readFile.mockResolvedValue(Buffer.from([1]))
})

describe('GET /api/admin/delivery-captures/[id]/photos/[index]', () => {
  it('requires a session and the deliveries view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(new NextRequest('http://localhost/api/admin/delivery-captures/c1/photos/0'), params('0'))).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await GET(new NextRequest('http://localhost/api/admin/delivery-captures/c1/photos/0'), params('0'))
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.deliveries.view')
  })

  it('blocks a venue the session cannot access', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await GET(new NextRequest('http://localhost/api/admin/delivery-captures/c1/photos/0?venueId=v2'), params('0'))
    expect(res.status).toBe(403)
    expect(prisma.deliveryCapture.findFirst).not.toHaveBeenCalled()
  })

  it('serves the private capture photo for the acting venue', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/delivery-captures/c1/photos/0?venueId=v1'), params('0'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(prisma.deliveryCapture.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('404s an out-of-range index', async () => {
    expect((await GET(new NextRequest('http://localhost/api/admin/delivery-captures/c1/photos/4'), params('4'))).status).toBe(404)
    expect(readFile).not.toHaveBeenCalled()
  })
})
