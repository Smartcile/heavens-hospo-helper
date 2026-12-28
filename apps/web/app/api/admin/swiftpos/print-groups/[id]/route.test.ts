import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { DELETE, PUT } from '@/app/api/admin/swiftpos/print-groups/[id]/route'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    swiftPosPrintGroup: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    swiftPosPrintGroupCategory: { deleteMany: vi.fn() },
    swiftPosPrinterPrintGroup: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

function session() {
  return {
    user: { id: 'staff-1', role: 'ADMIN', venueId: 'A', availableVenueIds: ['A', 'B'] },
  }
}

function request(
  path: string,
  opts?: { method?: string; body?: unknown; cookies?: Record<string, string> },
): NextRequest {
  return {
    nextUrl: new URL(`http://localhost${path}`),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session())
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValue({
    id: 'g-grill',
    name: 'Grill',
    swiftPosPrintGroupNumber: 1,
  })
  mocks.prisma.swiftPosPrintGroup.update.mockResolvedValue({
    id: 'g-grill',
    name: 'Hot Grill',
    swiftPosPrintGroupNumber: 2,
    sortOrder: 1,
  })
  mocks.prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: typeof mocks.prisma) => unknown)(mocks.prisma)
    }
    return Promise.all(arg as Promise<unknown>[])
  })
})

describe('PUT /api/admin/swiftpos/print-groups/[id]', () => {
  it('renames and renumbers a group in its venue', async () => {
    mocks.prisma.swiftPosPrintGroup.findFirst
      .mockResolvedValueOnce({
        id: 'g-grill',
        name: 'Grill',
        swiftPosPrintGroupNumber: 1,
      })
      .mockResolvedValueOnce(null)
    const res = await PUT(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'PUT',
        body: { venueId: 'A', name: 'Hot Grill', swiftPosPrintGroupNumber: 2 },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrintGroup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'g-grill', venueId: 'A', deletedAt: null } }),
    )
    expect(mocks.prisma.swiftPosPrintGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'g-grill' },
        data: { name: 'Hot Grill', swiftPosPrintGroupNumber: 2 },
      }),
    )
  })

  it('rejects a SwiftPOS number already assigned to another group', async () => {
    mocks.prisma.swiftPosPrintGroup.findFirst
      .mockResolvedValueOnce({ id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1 })
      .mockResolvedValueOnce({ id: 'other', name: 'Beer' })
    const res = await PUT(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'PUT',
        body: { venueId: 'A', swiftPosPrintGroupNumber: 18 },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(409)
    expect(mocks.prisma.swiftPosPrintGroup.update).not.toHaveBeenCalled()
  })

  it('returns 404 for an unknown/other-venue group and 403 without the edit grant', async () => {
    mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValueOnce(null)
    const missing = await PUT(
      request('/api/admin/swiftpos/print-groups/nope', {
        method: 'PUT',
        body: { venueId: 'A', name: 'X' },
      }),
      { params: { id: 'nope' } },
    )
    expect(missing.status).toBe(404)

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const denied = await PUT(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'PUT',
        body: { venueId: 'A', name: 'X' },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(denied.status).toBe(403)
  })

  it('validates the name/number and rejects an empty update', async () => {
    const badName = await PUT(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'PUT',
        body: { venueId: 'A', name: '' },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(badName.status).toBe(400)
    const empty = await PUT(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'PUT',
        body: { venueId: 'A' },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(empty.status).toBe(400)
    expect((await empty.json()).error).toBe('NOTHING TO UPDATE')
  })
})

describe('DELETE /api/admin/swiftpos/print-groups/[id]', () => {
  it('soft-deletes the group and clears its categories + printer links', async () => {
    const res = await DELETE(
      request('/api/admin/swiftpos/print-groups/g-grill?venueId=A', {
        method: 'DELETE',
        body: { venueId: 'A' },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrintGroupCategory.deleteMany).toHaveBeenCalledWith({
      where: { venueId: 'A', printGroupId: 'g-grill' },
    })
    expect(mocks.prisma.swiftPosPrinterPrintGroup.deleteMany).toHaveBeenCalledWith({
      where: { venueId: 'A', printGroupId: 'g-grill' },
    })
    expect(mocks.prisma.swiftPosPrintGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'g-grill' },
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
  })

  it('returns 404 for a group outside the venue', async () => {
    mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValueOnce(null)
    const res = await DELETE(
      request('/api/admin/swiftpos/print-groups/g-grill', {
        method: 'DELETE',
        body: { venueId: 'A' },
      }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(404)
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })
})
