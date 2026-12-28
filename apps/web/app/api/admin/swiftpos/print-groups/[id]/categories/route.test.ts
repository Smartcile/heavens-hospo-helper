import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { POST } from '@/app/api/admin/swiftpos/print-groups/[id]/categories/route'
import { DELETE } from '@/app/api/admin/swiftpos/print-groups/[id]/categories/[categoryId]/route'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    swiftPosPrintGroup: { findFirst: vi.fn() },
    swiftPosPrintGroupCategory: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

function session() {
  return {
    user: { id: 'staff-1', role: 'ADMIN', venueId: 'A', availableVenueIds: ['A'] },
  }
}

function request(body: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/swiftpos/print-groups'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session())
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValue({ id: 'g-grill' })
  mocks.prisma.swiftPosPrintGroupCategory.findUnique.mockResolvedValue(null)
  mocks.prisma.swiftPosPrintGroupCategory.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'c-new',
      printGroupId: data.printGroupId,
      categoryKey: data.categoryKey,
      label: data.label,
      swiftPosCategoryNumber: data.swiftPosCategoryNumber,
    }),
  )
  mocks.prisma.swiftPosPrintGroupCategory.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'c1',
      printGroupId: data.printGroupId,
      categoryKey: '#3',
      label: data.label,
      swiftPosCategoryNumber: data.swiftPosCategoryNumber,
    }),
  )
})

describe('POST /api/admin/swiftpos/print-groups/[id]/categories', () => {
  it('assigns a new category by categoryNumber-first key with a label', async () => {
    const res = await POST(
      request({
        venueId: 'A',
        categoryKey: 'Mains',
        categoryName: 'Mains',
        swiftPosCategoryNumber: 3,
        label: 'Hot Mains',
      }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.swiftPosPrintGroupCategory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          venueId: 'A',
          printGroupId: 'g-grill',
          categoryKey: '#3',
          label: 'Hot Mains',
          swiftPosCategoryNumber: 3,
        },
      }),
    )
  })

  it('moves an already-mapped category to the target group in place', async () => {
    mocks.prisma.swiftPosPrintGroupCategory.findUnique.mockResolvedValue({
      id: 'c1',
      printGroupId: 'g-bar',
      label: 'Mains',
      swiftPosCategoryNumber: 3,
    })
    const res = await POST(
      request({
        venueId: 'A',
        categoryKey: 'Mains',
        swiftPosCategoryNumber: 3,
        label: 'From Bar',
      }),
      { params: { id: 'g-grill' } },
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.moved).toBe(true)
    expect(mocks.prisma.swiftPosPrintGroupCategory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c1' },
        data: {
          printGroupId: 'g-grill',
          label: 'From Bar',
          swiftPosCategoryNumber: 3,
        },
      }),
    )
    expect(mocks.prisma.swiftPosPrintGroupCategory.create).not.toHaveBeenCalled()
  })

  it('falls back to a normalised name key when no category number is supplied', async () => {
    const res = await POST(
      request({ venueId: 'A', categoryKey: '  cold   larder ' }),
      { params: { id: 'g-grill' } },
    )
    expect(res.status).toBe(201)
    expect(mocks.prisma.swiftPosPrintGroupCategory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ categoryKey: 'COLD LARDER', label: 'cold   larder' }),
      }),
    )
  })

  it('validates the category input, group scope and edit grant', async () => {
    const empty = await POST(request({ venueId: 'A' }), { params: { id: 'g-grill' } })
    expect(empty.status).toBe(400)

    mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValueOnce(null)
    const missing = await POST(
      request({ venueId: 'A', categoryKey: 'Mains' }),
      { params: { id: 'nope' } },
    )
    expect(missing.status).toBe(404)

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const denied = await POST(
      request({ venueId: 'A', categoryKey: 'Mains' }),
      { params: { id: 'g-grill' } },
    )
    expect(denied.status).toBe(403)
  })
})

describe('DELETE /api/admin/swiftpos/print-groups/[id]/categories/[categoryId]', () => {
  it('removes a category mapping scoped to its venue and group', async () => {
    mocks.prisma.swiftPosPrintGroupCategory.findUnique.mockResolvedValue({
      id: 'c1',
      venueId: 'A',
      printGroupId: 'g-grill',
    })
    const res = await DELETE(
      request({ venueId: 'A' }),
      { params: { id: 'g-grill', categoryId: 'c1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrintGroupCategory.delete).toHaveBeenCalledWith({
      where: { id: 'c1' },
    })
  })

  it('returns 404 when the category belongs to another venue or group', async () => {
    mocks.prisma.swiftPosPrintGroupCategory.findUnique.mockResolvedValue({
      id: 'c1',
      venueId: 'B',
      printGroupId: 'g-grill',
    })
    const res = await DELETE(
      request({ venueId: 'A' }),
      { params: { id: 'g-grill', categoryId: 'c1' } },
    )
    expect(res.status).toBe(404)
    expect(mocks.prisma.swiftPosPrintGroupCategory.delete).not.toHaveBeenCalled()
  })
})
