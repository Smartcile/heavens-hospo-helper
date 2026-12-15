import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { department: { findMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { GET } from './route'

const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function request(url = 'http://localhost/api/admin/departments', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.department.findMany.mockResolvedValue([])
})

describe('GET /api/admin/departments', () => {
  it('returns 401 without a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request())
    expect(res.status).toBe(401)
  })

  it('returns the permission guard response unchanged', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(request())
    expect(res.status).toBe(403)
    expect(prisma.department.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read one accessible venue', async () => {
    const res = await GET(request('http://localhost/api/admin/departments?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.department.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null, venueId: 'v2' }) }),
    )
  })

  it('returns every venue when an admin gives no venueId', async () => {
    await GET(request())
    const call = prisma.department.findMany.mock.calls[0][0]
    expect(call.where).toEqual({ deletedAt: null })
  })

  it('refuses an admin reading a venue they cannot access', async () => {
    const res = await GET(request('http://localhost/api/admin/departments?venueId=v3'))
    expect(res.status).toBe(403)
    expect(prisma.department.findMany).not.toHaveBeenCalled()
  })

  it('honours a shared manager active-venue cookie', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await GET(request('http://localhost/api/admin/departments?venueId=v1', 'admin-active-venue=v2'))
    expect(prisma.department.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null, venueId: 'v2' }) }),
    )
  })

  it('keeps a manager on their effective venue regardless of the requested venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await GET(request('http://localhost/api/admin/departments?venueId=v2', 'admin-active-venue=unknown'))
    expect(prisma.department.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null, venueId: 'v1' }) }),
    )
  })
})
