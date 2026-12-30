import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: {
    supplierGroup: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    department: { findFirst: vi.fn() },
    supplierGroupMember: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { DELETE, PUT } from './route'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { id: 'g1' } }

const GROUP = {
  id: 'g1',
  venueId: 'v1',
  name: 'KITCHEN',
  departmentId: 'd1',
  sortOrder: 1,
  isActive: true,
}

const UPDATED_ROW = {
  ...GROUP,
  department: { name: 'BOH' },
  _count: { members: 2 },
}

describe('PUT /api/admin/supplier-groups/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.supplierGroup.findFirst.mockResolvedValue(GROUP)
    prisma.supplierGroup.findUnique.mockResolvedValue(null)
    prisma.department.findFirst.mockResolvedValue({ id: 'd2' })
    prisma.supplierGroup.update.mockResolvedValue(UPDATED_ROW)
  })

  it('requires session, permission and a live group in an accessible venue', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await PUT(req({ name: 'X' }), params)).status).toBe(401)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))
    expect((await PUT(req({ name: 'X' }), params)).status).toBe(403)

    guardAccess.mockResolvedValue(null)
    prisma.supplierGroup.findFirst.mockResolvedValue(null)
    expect((await PUT(req({ name: 'X' }), params)).status).toBe(404)

    prisma.supplierGroup.findFirst.mockResolvedValue(GROUP)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-other' } })
    expect((await PUT(req({ name: 'X' }), params)).status).toBe(403)
    expect(prisma.supplierGroup.update).not.toHaveBeenCalled()
  })

  it('patches name/department/sortOrder/isActive with validation', async () => {
    const res = await PUT(
      req({ name: ' kitchen 2 ', departmentId: ' d2 ', sortOrder: ' 7 ', isActive: false }),
      params,
    )

    expect(res.status).toBe(200)
    expect(prisma.department.findFirst).toHaveBeenCalledWith({
      where: { id: 'd2', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplierGroup.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { name: 'KITCHEN 2', departmentId: 'd2', sortOrder: 7, isActive: false },
      select: expect.any(Object),
    })
    expect(await res.json()).toMatchObject({
      id: 'g1',
      departmentName: 'BOH',
      supplierCount: 2,
    })
  })

  it('rejects blank name, non-live/foreign department, invalid sort order and duplicate names', async () => {
    expect((await PUT(req({ name: ' ' }), params)).status).toBe(400)
    expect((await PUT(req({ departmentId: '' }), params)).status).toBe(400)
    prisma.department.findFirst.mockResolvedValueOnce(null)
    expect((await PUT(req({ departmentId: 'd-x' }), params)).status).toBe(400)
    expect((await PUT(req({ sortOrder: 'abc' }), params)).status).toBe(400)
    expect((await PUT(req({ sortOrder: null }), params)).status).toBe(400)
    expect((await PUT(req({ isActive: 'yes' }), params)).status).toBe(400)

    prisma.supplierGroup.findUnique.mockResolvedValue({ id: 'g2' })
    const duplicate = await PUT(req({ name: 'BAR' }), params)
    expect(duplicate.status).toBe(409)

    // Renaming to its own name is not a clash.
    prisma.supplierGroup.findUnique.mockResolvedValue({ id: 'g1' })
    prisma.supplierGroup.findFirst.mockResolvedValue({ ...GROUP, name: 'DIFFERENT' })
    prisma.supplierGroup.update.mockResolvedValue(UPDATED_ROW)
    const same = await PUT(req({ name: 'KITCHEN' }), params)
    expect(same.status).toBe(200)
    expect(prisma.supplierGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: 'KITCHEN' } }),
    )
    expect(prisma.supplierGroup.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ name: 'BAR' }) }),
    )
  })
})

describe('DELETE /api/admin/supplier-groups/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(true)
    prisma.supplierGroup.findFirst.mockResolvedValue({ id: 'g1', venueId: 'v1' })
    prisma.supplierGroupMember.deleteMany.mockResolvedValue({ count: 3 })
    prisma.supplierGroup.update.mockResolvedValue({})
    prisma.$transaction.mockImplementation(
      async (
        fn: (tx: {
          supplierGroupMember: { deleteMany: typeof prisma.supplierGroupMember.deleteMany }
          supplierGroup: { update: typeof prisma.supplierGroup.update }
        }) => Promise<unknown>,
      ) =>
        fn({
          supplierGroupMember: { deleteMany: prisma.supplierGroupMember.deleteMany },
          supplierGroup: { update: prisma.supplierGroup.update },
        }),
    )
  })

  it('soft-deletes the group and clears its memberships in a transaction', async () => {
    const res = await DELETE({} as NextRequest, params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ success: true, suppliersDetached: 3 })
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'ops.inventory.delete',
    )
    expect(prisma.supplierGroupMember.deleteMany).toHaveBeenCalledWith({
      where: { supplierGroupId: 'g1' },
    })
    expect(prisma.supplierGroup.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('blocks a manager deleting another venue group and missing groups 404', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v-other' } })
    expect((await DELETE({} as NextRequest, params)).status).toBe(403)

    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    prisma.supplierGroup.findFirst.mockResolvedValue(null)
    expect((await DELETE({} as NextRequest, params)).status).toBe(404)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
