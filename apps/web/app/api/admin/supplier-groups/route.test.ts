import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    supplierGroup: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    department: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { GET, POST } from './route'

const getReq = (venueId?: string) =>
  new NextRequest(
    `http://localhost/api/admin/supplier-groups${venueId ? `?venueId=${venueId}` : ''}`,
  )

const postReq = (body: unknown) =>
  new NextRequest('http://localhost/api/admin/supplier-groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const GROUP_ROW = {
  id: 'g1',
  name: 'KITCHEN',
  departmentId: 'd1',
  sortOrder: 1,
  isActive: true,
  department: { name: 'BOH' },
  _count: { members: 2 },
}

describe('/api/admin/supplier-groups', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.supplierGroup.findMany.mockResolvedValue([GROUP_ROW])
    prisma.supplierGroup.findUnique.mockResolvedValue(null)
    prisma.department.findFirst.mockResolvedValue({ id: 'd1' })
    prisma.supplierGroup.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...data,
      id: 'g-new',
      department: { name: 'BOH' },
      _count: { members: 0 },
    }))
    prisma.supplierGroup.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...GROUP_ROW,
      ...data,
      id: 'g1',
    }))
  })

  it('GET requires a session, inventory view grant and venue access', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')

    guardAccess.mockResolvedValue(null)
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    expect((await GET(getReq('v3'))).status).toBe(403)
    expect(prisma.supplierGroup.findMany).not.toHaveBeenCalled()
  })

  it('GET lists live groups with department name and live supplier count', async () => {
    const res = await GET(getReq())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(prisma.supplierGroup.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      select: expect.objectContaining({
        id: true,
        name: true,
        departmentId: true,
        sortOrder: true,
        isActive: true,
        department: { select: { name: true } },
        _count: { select: { members: { where: { supplier: { deletedAt: null } } } } },
      }),
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    })
    expect(body).toEqual([
      {
        id: 'g1',
        name: 'KITCHEN',
        departmentId: 'd1',
        departmentName: 'BOH',
        sortOrder: 1,
        isActive: true,
        supplierCount: 2,
      },
    ])
  })

  it('GET locks a single-venue manager to their own venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-mgr' } })

    await GET(getReq('v-other'))

    expect(prisma.supplierGroup.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v-mgr', deletedAt: null } }),
    )
  })

  it('POST creates an uppercased group with the next sortOrder when omitted', async () => {
    prisma.supplierGroup.findMany.mockImplementation(async (args: { where?: unknown }) => {
      if (args?.where && (args.where as { venueId?: string }).venueId) {
        // First call is duplicate check via findUnique; siblings query has no deletedAt.
        return [{ sortOrder: 0 }, { sortOrder: 4 }]
      }
      return []
    })

    const res = await POST(
      postReq({ name: '  kitchen  ', departmentId: ' d1 ', isActive: true }),
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(prisma.department.findFirst).toHaveBeenCalledWith({
      where: { id: 'd1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplierGroup.create).toHaveBeenCalledWith({
      data: { venueId: 'v1', name: 'KITCHEN', departmentId: 'd1', sortOrder: 5, isActive: true },
      select: expect.any(Object),
    })
    expect(body).toMatchObject({ id: 'g-new', name: 'KITCHEN', supplierCount: 0 })
  })

  it('POST rejects missing name/department, invalid sortOrder, foreign department and duplicate name', async () => {
    expect((await POST(postReq({ departmentId: 'd1' }))).status).toBe(400)
    expect((await POST(postReq({ name: 'KITCHEN' }))).status).toBe(400)
    expect((await POST(postReq({ name: 'KITCHEN', departmentId: 'd1', sortOrder: 1.5 }))).status).toBe(400)
    expect((await POST(postReq({ name: 'KITCHEN', departmentId: 'd1', isActive: 'yes' }))).status).toBe(400)

    prisma.department.findFirst.mockResolvedValue(null)
    const foreign = await POST(postReq({ name: 'KITCHEN', departmentId: 'd-other' }))
    expect(foreign.status).toBe(400)

    prisma.department.findFirst.mockResolvedValue({ id: 'd1' })
    prisma.supplierGroup.findUnique.mockResolvedValue({ id: 'g1', deletedAt: null })
    const duplicate = await POST(postReq({ name: 'KITCHEN', departmentId: 'd1' }))
    expect(duplicate.status).toBe(409)
    expect(prisma.supplierGroup.create).not.toHaveBeenCalled()
  })

  it('POST revives a soft-deleted group name in place', async () => {
    prisma.supplierGroup.findUnique.mockResolvedValue({ id: 'g-dead', deletedAt: new Date() })

    const res = await POST(postReq({ name: 'kitchen', departmentId: 'd1', sortOrder: 2 }))

    expect(res.status).toBe(201)
    expect(prisma.supplierGroup.update).toHaveBeenCalledWith({
      where: { id: 'g-dead' },
      data: { name: 'KITCHEN', departmentId: 'd1', sortOrder: 2, isActive: true, deletedAt: null },
      select: expect.any(Object),
    })
    expect(prisma.supplierGroup.create).not.toHaveBeenCalled()
  })

  it('POST requires the inventory create grant', async () => {
    staffHasPermission.mockResolvedValue(false)

    const res = await POST(postReq({ name: 'KITCHEN', departmentId: 'd1' }))

    expect(res.status).toBe(403)
    expect(prisma.supplierGroup.create).not.toHaveBeenCalled()
  })
})
