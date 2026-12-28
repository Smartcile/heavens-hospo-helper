import { mockStaffWithAccess } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/admin/swiftpos/printers/route'
import { DELETE, PUT } from '@/app/api/admin/swiftpos/printers/[id]/route'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    swiftPosPrinter: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    swiftPosPrintGroup: { findMany: vi.fn() },
    swiftPosPrinterPrintGroup: {
      findMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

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
  mocks.getServerSession.mockResolvedValue({
    user: { id: 'staff-1', role: 'ADMIN', venueId: 'A', availableVenueIds: ['A', 'B'] },
  })
  mocks.prisma.staff.findUnique.mockResolvedValue(
    mockStaffWithAccess(['ops.menus.view', 'ops.menus.edit']),
  )
  mocks.prisma.swiftPosPrinter.findMany.mockResolvedValue([
    { id: 'p1', name: 'Grill Printer', printGroups: [{ printGroupId: 'g-grill' }] },
  ])
  mocks.prisma.swiftPosPrinter.findFirst.mockResolvedValue({ id: 'p1', name: 'Grill Printer' })
  mocks.prisma.swiftPosPrinter.create.mockResolvedValue({ id: 'p-new', name: 'Bar Printer' })
  mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValue([{ id: 'g-grill' }])
  mocks.prisma.swiftPosPrinterPrintGroup.findMany.mockResolvedValue([
    { printGroupId: 'g-grill' },
  ])
  mocks.prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: typeof mocks.prisma) => unknown)(mocks.prisma)
    }
    return Promise.all(arg as Promise<unknown>[])
  })
})

describe('GET/POST /api/admin/swiftpos/printers', () => {
  it('lists printers with their print groups', async () => {
    const res = await GET(request('/api/admin/swiftpos/printers?venueId=A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.printers).toEqual([
      { id: 'p1', name: 'Grill Printer', printGroupIds: ['g-grill'] },
    ])
    expect(body.canEdit).toBe(true)
  })

  it('creates a printer with initial group links at the venue', async () => {
    const res = await POST(
      request('/api/admin/swiftpos/printers', {
        method: 'POST',
        body: { venueId: 'A', name: ' Bar Printer ', printGroupIds: ['g-grill', 'g-grill'] },
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(mocks.prisma.swiftPosPrinter.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { venueId: 'A', name: 'Bar Printer' } }),
    )
    expect(mocks.prisma.swiftPosPrinterPrintGroup.create).toHaveBeenCalledWith({
      data: { venueId: 'A', printerId: 'p-new', printGroupId: 'g-grill' },
    })
    expect(body.printer).toEqual({
      id: 'p-new',
      name: 'Bar Printer',
      printGroupIds: ['g-grill'],
    })
  })

  it('validates the name, unknown group and edit grant', async () => {
    const badName = await POST(
      request('/api/admin/swiftpos/printers', {
        method: 'POST',
        body: { venueId: 'A', name: '' },
      }),
    )
    expect(badName.status).toBe(400)

    mocks.prisma.swiftPosPrintGroup.findMany.mockResolvedValueOnce([])
    const unknown = await POST(
      request('/api/admin/swiftpos/printers', {
        method: 'POST',
        body: { venueId: 'A', name: 'Printer', printGroupIds: ['missing'] },
      }),
    )
    expect(unknown.status).toBe(400)
    expect((await unknown.json()).error).toBe('UNKNOWN PRINT GROUP')

    mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess(['ops.menus.view']))
    const denied = await POST(
      request('/api/admin/swiftpos/printers', {
        method: 'POST',
        body: { venueId: 'A', name: 'Printer' },
      }),
    )
    expect(denied.status).toBe(403)
  })
})

describe('PUT/DELETE /api/admin/swiftpos/printers/[id]', () => {
  it('replaces the attached print-group set', async () => {
    const res = await PUT(
      request('/api/admin/swiftpos/printers/p1', {
        method: 'PUT',
        body: { venueId: 'A', printGroupIds: ['g-grill'] },
      }),
      { params: { id: 'p1' } },
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrinterPrintGroup.deleteMany).toHaveBeenCalledWith({
      where: { venueId: 'A', printerId: 'p1' },
    })
    expect(mocks.prisma.swiftPosPrinterPrintGroup.create).toHaveBeenCalledWith({
      data: { venueId: 'A', printerId: 'p1', printGroupId: 'g-grill' },
    })
    expect(body.printer).toEqual({ id: 'p1', name: 'Grill Printer', printGroupIds: ['g-grill'] })
  })

  it('renames without touching the group links and rejects an empty update', async () => {
    const res = await PUT(
      request('/api/admin/swiftpos/printers/p1', {
        method: 'PUT',
        body: { venueId: 'A', name: 'Hot Printer' },
      }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrinter.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { name: 'Hot Printer' },
    })
    expect(mocks.prisma.swiftPosPrinterPrintGroup.deleteMany).not.toHaveBeenCalled()
    expect((await res.json()).printer.printGroupIds).toEqual(['g-grill'])

    const empty = await PUT(
      request('/api/admin/swiftpos/printers/p1', {
        method: 'PUT',
        body: { venueId: 'A' },
      }),
      { params: { id: 'p1' } },
    )
    expect(empty.status).toBe(400)
  })

  it('returns 404 for a printer outside the venue and soft-deletes on DELETE', async () => {
    mocks.prisma.swiftPosPrinter.findFirst.mockResolvedValueOnce(null)
    const missing = await PUT(
      request('/api/admin/swiftpos/printers/nope', {
        method: 'PUT',
        body: { venueId: 'A', name: 'X' },
      }),
      { params: { id: 'nope' } },
    )
    expect(missing.status).toBe(404)

    const res = await DELETE(
      request('/api/admin/swiftpos/printers/p1', {
        method: 'DELETE',
        body: { venueId: 'A' },
      }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.swiftPosPrinterPrintGroup.deleteMany).toHaveBeenCalledWith({
      where: { venueId: 'A', printerId: 'p1' },
    })
    expect(mocks.prisma.swiftPosPrinter.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
  })
})
