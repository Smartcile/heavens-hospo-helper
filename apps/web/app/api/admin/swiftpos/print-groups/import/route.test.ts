import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { POST } from '@/app/api/admin/swiftpos/print-groups/import/route'
import { SwiftPosHttpError } from '@/lib/swiftpos.server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  loadVenuePrintGroups: vi.fn(),
  loadSwiftPosPrintGroupSource: vi.fn(),
  resolveSwiftPosVenue: vi.fn(),
  resolveSwiftPosIdentity: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn() },
    swiftPosPrintGroup: { create: vi.fn() },
    swiftPosPrintGroupCategory: { upsert: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/swiftpos-print-groups.server', () => ({
  loadVenuePrintGroups: mocks.loadVenuePrintGroups,
  loadSwiftPosPrintGroupSource: mocks.loadSwiftPosPrintGroupSource,
}))
vi.mock('@/lib/swiftpos-source.server', () => ({
  SWIFTPOS_CONSUMER_SELECT: {},
  resolveSwiftPosVenue: mocks.resolveSwiftPosVenue,
}))
vi.mock('@/lib/swiftpos-identity.server', () => ({
  resolveSwiftPosIdentity: mocks.resolveSwiftPosIdentity,
}))

function request(body: unknown): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/swiftpos/print-groups/import'),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { id: 'staff-1', role: 'ADMIN', venueId: 'A', availableVenueIds: ['A'] },
  })
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'A', name: 'VENUE A' })
  mocks.resolveSwiftPosVenue.mockResolvedValue({
    ok: true,
    context: { connection: { baseUrl: 'http://swift-a:5080', authMode: 'NONE', authToken: null } },
  })
  mocks.resolveSwiftPosIdentity.mockResolvedValue({ canProceed: true, message: 'OK' })
  mocks.loadVenuePrintGroups.mockResolvedValue([
    {
      id: 'g-grill',
      name: 'Grill',
      swiftPosPrintGroupNumber: 1,
      sortOrder: 1,
      categories: [
        { id: 'c1', categoryKey: '#3', label: 'Functions', swiftPosCategoryNumber: 3 },
      ],
      printerIds: [],
    },
  ])
  mocks.loadSwiftPosPrintGroupSource.mockResolvedValue({
    source: 'print-groups',
    truncated: false,
    details: {
      printGroups: [
        {
          printGroupNumber: 1,
          printGroupName: 'Main Meals',
          categories: [
            { categoryNumber: 3, categoryName: 'Functions' },
            { categoryNumber: 1, categoryName: 'Mains' },
          ],
        },
        {
          printGroupNumber: 4,
          printGroupName: 'Pizzas',
          categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
        },
      ],
      printerMapping: { available: false, note: 'local' },
    },
  })
  mocks.prisma.swiftPosPrintGroup.create.mockResolvedValue({ id: 'g-pizzas' })
  mocks.prisma.swiftPosPrintGroupCategory.upsert.mockResolvedValue({})
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('POST /api/admin/swiftpos/print-groups/import', () => {
  it('copies missing groups/categories, matches existing ones and never moves a mapped category', async () => {
    const res = await POST(request({ venueId: 'A' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.source).toBe('print-groups')
    expect(mocks.prisma.swiftPosPrintGroup.create).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.swiftPosPrintGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          venueId: 'A',
          name: 'Pizzas',
          swiftPosPrintGroupNumber: 4,
          sortOrder: 2,
        },
      }),
    )
    // Functions (#3) already exists; Mains (#1) + Pizzas (#12) are copied.
    expect(mocks.prisma.swiftPosPrintGroupCategory.upsert).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.swiftPosPrintGroupCategory.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_categoryKey: { venueId: 'A', categoryKey: '#1' } },
        create: expect.objectContaining({
          venueId: 'A',
          printGroupId: 'g-grill',
          categoryKey: '#1',
          label: 'Mains',
          swiftPosCategoryNumber: 1,
        }),
      }),
    )
    expect(mocks.prisma.swiftPosPrintGroupCategory.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_categoryKey: { venueId: 'A', categoryKey: '#12' } },
        create: expect.objectContaining({ printGroupId: 'g-pizzas' }),
      }),
    )
    expect(body.counts).toEqual({
      groupsCreated: 1,
      groupsMatched: 1,
      categoriesCreated: 2,
      categoriesExisting: 1,
    })
  })

  it('returns the fallback source marker from an older SwiftDOSnet build', async () => {
    mocks.loadSwiftPosPrintGroupSource.mockResolvedValue({
      source: 'fallback',
      truncated: true,
      details: { printGroups: [], printerMapping: null },
    })
    const res = await POST(request({ venueId: 'A' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.source).toBe('fallback')
    expect(body.truncated).toBe(true)
  })

  it('surfaces vendor errors without writing local rows', async () => {
    mocks.loadSwiftPosPrintGroupSource.mockRejectedValue(
      new SwiftPosHttpError(500, 'SwiftDOSnet returned 500 Internal Server Error'),
    )
    const res = await POST(request({ venueId: 'A' }))
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('COULD NOT REACH SWIFTDOSNET')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires a connection, an unblocked identity and the edit grant', async () => {
    mocks.resolveSwiftPosVenue.mockResolvedValueOnce({
      ok: true,
      context: { connection: null },
    })
    const notConnected = await POST(request({ venueId: 'A' }))
    expect(notConnected.status).toBe(400)

    mocks.resolveSwiftPosIdentity.mockResolvedValueOnce({
      canProceed: false,
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    const blocked = await POST(request({ venueId: 'A' }))
    expect(blocked.status).toBe(409)

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const denied = await POST(request({ venueId: 'A' }))
    expect(denied.status).toBe(403)
  })
})
