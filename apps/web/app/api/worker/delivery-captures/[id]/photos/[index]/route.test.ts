import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import type { NextRequest } from 'next/server'

const { getWorkerSession, prisma, readFile } = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  prisma: { deliveryCapture: { findFirst: vi.fn() } },
  readFile: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/upload-image.server', () => ({ compressImage: vi.fn() }))
vi.mock('@/lib/storage', () => ({
  storageRoot: () => '/uploads',
  resolveWithinRoot: (root: string, rel: string) => `${root}/${rel}`,
}))
vi.mock('node:fs/promises', () => ({ readFile, mkdir: vi.fn(), writeFile: vi.fn() }))

import { GET } from './route'

const request = {} as NextRequest
const params = (index: string) => ({ params: { id: 'c1', index } })

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'st1', venueId: 'v1', role: 'STAFF', firstName: 'ALEX' })
  prisma.deliveryCapture.findFirst.mockResolvedValue({
    photoUrls: ['delivery-captures/v1/2026-12-15/page-1.jpg'],
  })
  readFile.mockResolvedValue(Buffer.from([1, 2, 3]))
})

describe('GET /api/worker/delivery-captures/[id]/photos/[index]', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    const res = await GET(request, params('0'))
    expect(res.status).toBe(401)
    expect(prisma.deliveryCapture.findFirst).not.toHaveBeenCalled()
  })

  it('rejects a malformed or out-of-range index', async () => {
    expect((await GET(request, params('x'))).status).toBe(404)
    expect((await GET(request, params('-1'))).status).toBe(404)
    expect((await GET(request, params('1'))).status).toBe(404)
    expect(readFile).not.toHaveBeenCalled()
  })

  it('404s a capture from another venue', async () => {
    prisma.deliveryCapture.findFirst.mockResolvedValue(null)
    const res = await GET(request, params('0'))
    expect(res.status).toBe(404)
    expect(prisma.deliveryCapture.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('serves the private file with no-store and the stored content type', async () => {
    const res = await GET(request, params('0'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/jpeg')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(readFile).toHaveBeenCalledWith('/uploads/delivery-captures/v1/2026-12-15/page-1.jpg')
  })

  it('404s when the stored file is missing', async () => {
    readFile.mockRejectedValue(new Error('ENOENT'))
    expect((await GET(request, params('0'))).status).toBe(404)
  })
})
