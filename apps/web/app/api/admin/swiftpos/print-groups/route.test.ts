import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/admin/swiftpos/print-groups/route'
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
    swiftPosPrintGroup: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    swiftPosPrinter: { findMany: vi.fn() },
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

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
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

const GROUP = {
  id: 'g-grill',
  name: 'Grill',
  swiftPosPrintGroupNumber: 1,
  sortOrder: 1,
  categories: [{ id: 'c1', categoryKey: '#3', label: 'Mains', swiftPosCategoryNumber: 3 }],
  printerIds: ['p1'],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.venue.findUnique.mockResolvedValue({ id: 'A', name: 'VENUE A' })
  mocks.resolveSwiftPosVenue.mockResolvedValue({
    ok: true,
    context: { connection: { baseUrl: 'http://swift-a:5080', authMode: 'NONE', authToken: null }, fingerprint: 'f' },
  })
  mocks.resolveSwiftPosIdentity.mockResolvedValue({
    status: 'OK',
    canProceed: true,
    message: 'OK',
  })
  mocks.loadVenuePrintGroups.mockResolvedValue([GROUP])
  mocks.loadSwiftPosPrintGroupSource.mockResolvedValue({
    source: 'print-groups',
    truncated: false,
    details: {
      printGroups: [
        {
          printGroupNumber: 1,
          printGroupName: 'Main Meals',
          categories: [{ categoryNumber: 3, categoryName: 'Mains' }],
        },
      ],
      printerMapping: { available: false, note: 'manage printer assignments locally' },
    },
  })
  mocks.prisma.swiftPosPrinter.findMany.mockResolvedValue([
    { id: 'p1', name: 'Grill Printer', printGroups: [{ printGroupId: 'g-grill' }] },
  ])
  mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValue(null)
  mocks.prisma.swiftPosPrintGroup.create.mockResolvedValue({
    id: 'g-new',
    name: 'Bar',
    swiftPosPrintGroupNumber: 4,
    sortOrder: 2,
  })
})

describe('GET /api/admin/swiftpos/print-groups', () => {
  it('returns local prints groups, categories, printers and the fail-soft SwiftPOS preview', async () => {
    const res = await GET(request('/api/admin/swiftpos/print-groups?venueId=A'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(body.venueId).toBe('A')
    expect(body.canEdit).toBe(true)
    expect(body.printGroups).toEqual([GROUP])
    expect(body.printers).toEqual([
      { id: 'p1', name: 'Grill Printer', printGroupIds: ['g-grill'] },
    ])
    expect(body.swiftpos).toEqual({
      available: true,
      source: 'print-groups',
      printGroups: [
        {
          printGroupNumber: 1,
          printGroupName: 'Main Meals',
          categories: [{ categoryNumber: 3, categoryName: 'Mains' }],
        },
      ],
      printerMapping: { available: false, note: 'manage printer assignments locally' },
      truncated: false,
      error: null,
    })
  })

  it('marks a view-only manager canEdit=false and stops vendor preview before auth failure', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const res = await GET(request('/api/admin/swiftpos/print-groups?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.canEdit).toBe(false)
  })

  it('keeps local groups when the SwiftPOS preview fails soft', async () => {
    mocks.loadSwiftPosPrintGroupSource.mockRejectedValue(
      new SwiftPosHttpError(404, 'SwiftDOSnet returned 404 Not Found'),
    )
    const res = await GET(request('/api/admin/swiftpos/print-groups?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.printGroups).toEqual([GROUP])
    expect(body.swiftpos.available).toBe(false)
    expect(body.swiftpos.printGroups).toEqual([])
    expect(body.swiftpos.error).toContain('COULD NOT REACH SWIFTDOSNET')
  })

  it('reports an identity block in the preview without failing the local list', async () => {
    mocks.resolveSwiftPosIdentity.mockResolvedValue({
      status: 'MISMATCH',
      canProceed: false,
      message: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    const res = await GET(request('/api/admin/swiftpos/print-groups?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.printGroups).toEqual([GROUP])
    expect(body.swiftpos).toMatchObject({
      available: false,
      error: 'NOT A SWIFTDOSNET ENDPOINT',
    })
    expect(mocks.loadSwiftPosPrintGroupSource).not.toHaveBeenCalled()
  })

  it('refuses an inaccessible venue and a missing view grant', async () => {
    const denied = await GET(request('/api/admin/swiftpos/print-groups?venueId=C'))
    expect(denied.status).toBe(403)
    expect(mocks.prisma.swiftPosPrinter.findMany).not.toHaveBeenCalled()

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess([]))
    const noPerm = await GET(request('/api/admin/swiftpos/print-groups?venueId=A'))
    expect(noPerm.status).toBe(403)
  })
})

describe('POST /api/admin/swiftpos/print-groups', () => {
  it('creates a group with the next sort order', async () => {
    mocks.prisma.swiftPosPrintGroup.findFirst
      .mockResolvedValueOnce(null) // duplicate number check
      .mockResolvedValueOnce({ sortOrder: 1 }) // last sort order
    const res = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { venueId: 'A', name: ' Bar ', swiftPosPrintGroupNumber: '4' },
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(mocks.prisma.swiftPosPrintGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          venueId: 'A',
          name: 'Bar',
          swiftPosPrintGroupNumber: 4,
          sortOrder: 2,
        },
      }),
    )
    expect(body.printGroup).toMatchObject({ id: 'g-new', name: 'Bar' })
  })

  it('validates the name, number and duplicate SwiftPOS number', async () => {
    const badName = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { venueId: 'A', name: '  ' },
      }),
    )
    expect(badName.status).toBe(400)
    expect((await badName.json()).error).toBe('PRINT GROUP NAME IS REQUIRED')

    const badNumber = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { venueId: 'A', name: 'Bar', swiftPosPrintGroupNumber: 'abc' },
      }),
    )
    expect(badNumber.status).toBe(400)

    mocks.prisma.swiftPosPrintGroup.findFirst.mockResolvedValueOnce({
      id: 'other',
      name: 'Beer',
    })
    const clash = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { venueId: 'A', name: 'Bar', swiftPosPrintGroupNumber: 18 },
      }),
    )
    expect(clash.status).toBe(409)
    expect((await clash.json()).error).toBe(
      'SWIFTPOS PRINT GROUP 18 IS ALREADY ASSIGNED TO BEER',
    )
    expect(mocks.prisma.swiftPosPrintGroup.create).not.toHaveBeenCalled()
  })

  it('requires the edit grant and a concrete venue', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const viewOnly = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { venueId: 'A', name: 'Bar' },
      }),
    )
    expect(viewOnly.status).toBe(403)

    mocks.prisma.staff.findUnique.mockResolvedValue(
      mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
    )
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const noVenue = await POST(
      request('/api/admin/swiftpos/print-groups', {
        method: 'POST',
        body: { name: 'Bar' },
        cookies: { 'admin-active-venue': 'all' },
      }),
    )
    expect(noVenue.status).toBe(400)
    expect((await noVenue.json()).code).toBe('VENUE_REQUIRED')
  })

  it('rejects a malformed body', async () => {
    const res = await POST(
      request('/api/admin/swiftpos/print-groups', { method: 'POST', body: 'no' }),
    )
    expect(res.status).toBe(400)
  })
})
