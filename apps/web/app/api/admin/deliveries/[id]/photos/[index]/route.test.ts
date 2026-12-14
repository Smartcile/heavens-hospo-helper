import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, prisma, readFile } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  prisma: { delivery: { findFirst: vi.fn() } },
  readFile: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/upload-image.server', () => ({ compressImage: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  storageRoot: () => '/uploads',
  resolveWithinRoot: (root: string, rel: string) => `${root}/${rel}`,
}))
vi.mock('node:fs/promises', () => ({ readFile, mkdir: vi.fn(), writeFile: vi.fn() }))

import { GET } from './route'

const params = (index: string) => ({ params: { id: 'd1', index } })

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.delivery.findFirst.mockResolvedValue({
    photoUrls: ['delivery-captures/v1/2026-12-15/page-1.jpg'],
  })
  readFile.mockResolvedValue(Buffer.from([1]))
})

describe('GET /api/admin/deliveries/[id]/photos/[index]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(new NextRequest('http://localhost/api/admin/deliveries/d1/photos/0'), params('0'))).status).toBe(401)
  })

  it('404s a delivery outside the acting venue', async () => {
    prisma.delivery.findFirst.mockResolvedValue(null)
    const res = await GET(new NextRequest('http://localhost/api/admin/deliveries/d1/photos/0?venueId=v1'), params('0'))
    expect(res.status).toBe(404)
    expect(prisma.delivery.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'd1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('serves completed-delivery evidence privately', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/deliveries/d1/photos/0?venueId=v1'), params('0'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(readFile).toHaveBeenCalledWith('/uploads/delivery-captures/v1/2026-12-15/page-1.jpg')
  })

  it('404s a missing file', async () => {
    readFile.mockRejectedValue(new Error('ENOENT'))
    expect((await GET(new NextRequest('http://localhost/api/admin/deliveries/d1/photos/0'), params('0'))).status).toBe(404)
  })
})
