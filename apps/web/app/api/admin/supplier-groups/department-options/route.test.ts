import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: { department: { findMany: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { GET } from './route'

const request = (venueId?: string) =>
  new NextRequest(
    `http://localhost/api/admin/supplier-groups/department-options${venueId ? `?venueId=${venueId}` : ''}`,
  )

describe('/api/admin/supplier-groups/department-options', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.department.findMany.mockResolvedValue([
      { id: 'd1', name: 'BOH' },
      { id: 'd2', name: 'FOH' },
    ])
  })

  it('requires a session and inventory view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(request())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))
    expect((await GET(request())).status).toBe(403)
    expect(prisma.department.findMany).not.toHaveBeenCalled()
  })

  it('returns only live venue departments with id/name', async () => {
    const res = await GET(request())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    expect(prisma.department.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    })
    expect(body).toEqual([
      { id: 'd1', name: 'BOH' },
      { id: 'd2', name: 'FOH' },
    ])
  })

  it('locks a manager to their own venue and rejects a foreign venue for multi-venue sessions', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-mgr' } })
    await GET(request('v-other'))
    expect(prisma.department.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v-mgr', deletedAt: null } }),
    )

    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    expect((await GET(request('v3'))).status).toBe(403)
  })
})
