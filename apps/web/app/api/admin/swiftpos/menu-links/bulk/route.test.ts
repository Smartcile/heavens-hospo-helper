import { mockNoStaffAccess, mockStaffWithPermissionRows } from '@/test-helpers/access'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { POST } from '@/app/api/admin/swiftpos/menu-links/bulk/route'
import { MAX_BULK_LINKS } from '@/lib/swiftpos-link-planner'
import { allPermissionKeys } from '@/lib/permissions/registry'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    menuItem: { findMany: vi.fn(), updateMany: vi.fn() },
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

function session(role: 'ADMIN' | 'MANAGER' | 'STAFF', homeVenueId: string, availableVenueIds: string[]) {
  return {
    user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds },
  }
}

function request(
  opts?: { body?: unknown; cookies?: Record<string, string> },
): NextRequest {
  return {
    nextUrl: new URL('http://localhost/api/admin/swiftpos/menu-links/bulk'),
    cookies: {
      get: (name: string) =>
        opts?.cookies?.[name] ? { value: opts.cookies[name] } : undefined,
    },
    json: async () => opts?.body ?? null,
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.staff.findUnique.mockResolvedValue(mockStaffWithPermissionRows(allPermissionKeys().map((permissionKey) => ({ permissionKey }))))
  mocks.prisma.menuItem.findMany.mockResolvedValue([])
  mocks.prisma.menuItem.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('POST /api/admin/swiftpos/menu-links/bulk auth + validation', () => {
  it('returns 401 without a session', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    const res = await POST(
      request({ body: { venueId: 'A', pairs: [{ menuItemId: 'm1', inventoryCode: 'X' }] } }),
    )
    expect(res.status).toBe(401)
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 403 when the manager lacks ops.menus.edit', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A']))
    mocks.prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await POST(
      request({ body: { venueId: 'A', pairs: [{ menuItemId: 'm1', inventoryCode: 'X' }] } }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 403 when the caller lacks ops.menus.edit', async () => {
    mocks.getServerSession.mockResolvedValue(session('STAFF', 'A', ['A']))
    mocks.prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await POST(
      request({ body: { venueId: 'A', pairs: [{ menuItemId: 'm1', inventoryCode: 'X' }] } }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 403 for an admin requesting an inaccessible venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
    const res = await POST(
      request({ body: { venueId: 'C', pairs: [{ menuItemId: 'm1', inventoryCode: 'X' }] } }),
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 422 on malformed bodies, empty pairs and blank codes', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))

    expect((await POST(request({ body: null }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A', pairs: 'nope' } }))).status).toBe(422)
    expect((await POST(request({ body: { venueId: 'A', pairs: [] } }))).status).toBe(422)
    expect(
      (
        await POST(
          request({ body: { venueId: 'A', pairs: [{ menuItemId: 'm1', inventoryCode: '   ' }] } }),
        )
      ).status,
    ).toBe(422)
    expect(
      (
        await POST(
          request({ body: { venueId: 'A', pairs: [{ menuItemId: '', inventoryCode: 'X' }] } }),
        )
      ).status,
    ).toBe(422)
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 422 over the bulk cap with the cap in the message', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    const pairs = Array.from({ length: MAX_BULK_LINKS + 1 }, (_, i) => ({
      menuItemId: `m${i}`,
      inventoryCode: `CODE ${i}`,
    }))
    const res = await POST(request({ body: { venueId: 'A', pairs } }))
    const body = await res.json()
    expect(res.status).toBe(422)
    expect(body.error).toContain(String(MAX_BULK_LINKS))
    expect(mocks.prisma.menuItem.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/swiftpos/menu-links/bulk apply', () => {
  it('locks a single-venue manager to the active venue and ignores the body venueId', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'B', ['B']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'mb', name: 'B ITEM', swiftPosId: null },
    ])

    const res = await POST(
      request({
        cookies: { 'admin-active-venue': 'B' },
        body: { venueId: 'A', pairs: [{ menuItemId: 'mb', inventoryCode: 'B CODE' }] },
      }),
    )

    expect(res.status).toBe(200)
    expect(mocks.prisma.menuItem.findMany).toHaveBeenCalledWith({
      where: { venueId: 'B', deletedAt: null },
      select: { id: true, name: true, swiftPosId: true },
    })
    expect(mocks.prisma.menuItem.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb', venueId: 'B', deletedAt: null },
      data: { swiftPosId: 'B CODE' },
    })
  })

  it('applies every READY pair in one transaction writing only swiftPosId', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ONE', swiftPosId: null },
      { id: 'm2', name: 'TWO', swiftPosId: null },
    ])

    const res = await POST(
      request({
        body: {
          venueId: 'A',
          pairs: [
            { menuItemId: 'm1', inventoryCode: 'CODE ONE' },
            { menuItemId: 'm2', inventoryCode: 'CODE TWO' },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, applied: 2, replaced: 0, noop: 0, skipped: 0 })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.menuItem.updateMany).toHaveBeenCalledTimes(2)
    for (const call of mocks.prisma.menuItem.updateMany.mock.calls) {
      expect(Object.keys((call[0] as { data: Record<string, unknown> }).data)).toEqual(['swiftPosId'])
    }
  })

  it('counts NOOP and REPLACE rows and reports a vanished row as skipped', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'KEEP', swiftPosId: 'KEEP CODE' },
      { id: 'm2', name: 'REPLACE', swiftPosId: 'OLD CODE' },
      { id: 'm3', name: 'READY', swiftPosId: null },
      { id: 'm4', name: 'GONE', swiftPosId: null },
    ])
    mocks.prisma.menuItem.updateMany.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        count: where.id === 'm4' ? 0 : 1,
      }),
    )

    const res = await POST(
      request({
        body: {
          venueId: 'A',
          pairs: [
            { menuItemId: 'm1', inventoryCode: 'KEEP CODE' },
            { menuItemId: 'm2', inventoryCode: 'NEW CODE' },
            { menuItemId: 'm3', inventoryCode: 'CODE 3' },
            { menuItemId: 'm4', inventoryCode: 'CODE 4' },
          ],
        },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, applied: 1, replaced: 1, noop: 1, skipped: 1 })
    expect(mocks.prisma.menuItem.updateMany).toHaveBeenCalledTimes(3)
    const ids = mocks.prisma.menuItem.updateMany.mock.calls.map(
      (call) => (call[0] as { where: { id: string } }).where.id,
    )
    expect(ids).toEqual(['m2', 'm3', 'm4'])
  })
})

describe('POST /api/admin/swiftpos/menu-links/bulk conflicts (zero writes)', () => {
  it('409s the whole batch when a code is already held by another local item', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'MINE', swiftPosId: null },
      { id: 'm2', name: 'OTHER ASAHI', swiftPosId: 'TAP ASAHI' },
    ])

    const res = await POST(
      request({
        body: {
          venueId: 'A',
          pairs: [
            { menuItemId: 'm1', inventoryCode: 'tap asahi' },
            { menuItemId: 'm1', inventoryCode: 'tap asahi' },
          ],
        },
      }),
    )
    const body = await res.json()

    // Repeated item/code also conflicts before any write.
    expect(res.status).toBe(409)
    expect(body.error).toBe('CODE CONFLICT')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.updateMany).not.toHaveBeenCalled()
  })

  it('409s CODE_TAKEN with the current holder and the single-PUT message shape', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'MINE', swiftPosId: null },
      { id: 'm2', name: 'OTHER ASAHI', swiftPosId: 'TAP ASAHI' },
    ])

    const res = await POST(
      request({
        body: { venueId: 'A', pairs: [{ menuItemId: 'm1', inventoryCode: 'tap asahi' }] },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toBe('CODE CONFLICT')
    expect(body.conflicts[0]).toMatchObject({
      menuItemId: 'm1',
      issue: 'CODE_TAKEN',
      holder: { id: 'm2', name: 'OTHER ASAHI' },
      message: 'OTHER ASAHI IS ALREADY LINKED TO SWIFTPOS CODE tap asahi',
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.updateMany).not.toHaveBeenCalled()
  })

  it('409s repeated codes and repeated items with no writes', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ONE', swiftPosId: null },
      { id: 'm2', name: 'TWO', swiftPosId: null },
    ])

    const repeatedCode = await POST(
      request({
        body: {
          venueId: 'A',
          pairs: [
            { menuItemId: 'm1', inventoryCode: 'X' },
            { menuItemId: 'm2', inventoryCode: 'x' },
          ],
        },
      }),
    )
    const codeBody = await repeatedCode.json()
    expect(repeatedCode.status).toBe(409)
    expect(codeBody.conflicts.map((c: { issue: string }) => c.issue)).toEqual([
      'CODE_REPEATED',
      'CODE_REPEATED',
    ])

    const repeatedItem = await POST(
      request({
        body: {
          venueId: 'A',
          pairs: [
            { menuItemId: 'm1', inventoryCode: 'X' },
            { menuItemId: 'm1', inventoryCode: 'Y' },
          ],
        },
      }),
    )
    const itemBody = await repeatedItem.json()
    expect(repeatedItem.status).toBe(409)
    expect(itemBody.conflicts.map((c: { issue: string }) => c.issue)).toEqual([
      'ITEM_REPEATED',
      'ITEM_REPEATED',
    ])
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.menuItem.updateMany).not.toHaveBeenCalled()
  })

  it('409s an unknown or foreign item as UNKNOWN_ITEM with no writes', async () => {
    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm1', name: 'ONE', swiftPosId: null },
    ])

    const res = await POST(
      request({
        body: { venueId: 'A', pairs: [{ menuItemId: 'foreign', inventoryCode: 'X' }] },
      }),
    )
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.conflicts[0]).toMatchObject({ menuItemId: 'foreign', issue: 'UNKNOWN_ITEM' })
    expect(mocks.prisma.menuItem.updateMany).not.toHaveBeenCalled()
  })
})
