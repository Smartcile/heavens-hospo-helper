import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: { shift: { updateMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { POST } from './route'

function request(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/roster/publish', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const WEEK = { start: '2026-12-14', end: '2026-12-20', published: true }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.shift.updateMany.mockResolvedValue({ count: 3 })
})

describe('POST /api/admin/roster/publish', () => {
  it('refuses a manager publishing another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(request({ ...WEEK, venueId: 'v2' }, 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.shift.updateMany).not.toHaveBeenCalled()
  })

  it('publishes the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(request({ ...WEEK, venueId: 'v2' }, 'admin-active-venue=v2'))
    expect(res.status).toBe(200)
    expect(prisma.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('lets an admin publish any accessible venue', async () => {
    const res = await POST(request({ ...WEEK, venueId: 'v2' }))
    expect(res.status).toBe(200)
    expect(prisma.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await POST(request({ ...WEEK, venueId: 'v9' }))
    expect(res.status).toBe(403)
    expect(prisma.shift.updateMany).not.toHaveBeenCalled()
  })

  it('requires start and end dates', async () => {
    const res = await POST(request({ venueId: 'v1' }))
    expect(res.status).toBe(400)
  })
})
