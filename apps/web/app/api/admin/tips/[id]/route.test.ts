import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, tx, getServerSession, guardAccess, getManagerVenueId } = vi.hoisted(() => {
  const tx = {
    tipsShare: { update: vi.fn(), create: vi.fn() },
  }
  return {
    tx,
    prisma: {
      tipsPeriod: { findUnique: vi.fn(), update: vi.fn() },
      tipsShare: { findMany: vi.fn() },
      staff: { findUnique: vi.fn(), findMany: vi.fn() },
      $transaction: vi.fn(),
    },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    getManagerVenueId: vi.fn(),
  }
})

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {}, TipsShareStatus: { PLANNED: 'PLANNED' } }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId  }
})

import { PUT } from './route'

const req = (body: unknown) =>
  ({ json: async () => body, nextUrl: new URL('http://localhost') } as unknown as NextRequest)

const period = (shares: unknown[]) => ({
  id: 'p1',
  venueId: 'v1',
  label: 'FEB',
  fromDate: new Date('2026-02-01T00:00:00.000Z'),
  toDate: new Date('2026-02-28T00:00:00.000Z'),
  cashCounts: {},
  posTotal: 0,
  notes: null,
  fullyIssuedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  shares,
})

const share = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  tipsPeriodId: 'p1',
  staffId: 's1',
  name: 'ALEX CHEN',
  hours: 2,
  shareWeight: 1,
  sortOrder: 0,
  status: 'PLANNED',
  approvalNote: null,
  issueNote: null,
  approvedAt: null,
  issuedAt: null,
  deletedAt: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue(null)
  prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx))
  prisma.tipsPeriod.findUnique.mockImplementation(async (args: { include?: unknown }) =>
    args.include ? period([share()]) : { id: 'p1', venueId: 'v1', deletedAt: null },
  )
  prisma.tipsPeriod.update.mockResolvedValue({})
  prisma.tipsShare.findMany.mockResolvedValue([share()])
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', firstName: 'ALEX', lastName: 'CHEN' }])
  tx.tipsShare.update.mockResolvedValue({})
  tx.tipsShare.create.mockResolvedValue({ id: 'new1' })
})

describe('PUT /api/admin/tips/[id]', () => {
  it('merges rows by id and leaves the share status untouched', async () => {
    const res = await PUT(
      req({
        shares: [
          { id: 'r1', staffId: 's1', name: 'ALEX CHEN', hours: 8, shareWeight: 1, sortOrder: 0 },
          { staffId: null, name: ' walk in ', hours: 2, shareWeight: 0.5, sortOrder: 1 },
        ],
      }),
      { params: { id: 'p1' } },
    )

    expect(res.status).toBe(200)
    expect(tx.tipsShare.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.not.objectContaining({ status: expect.anything() }),
      }),
    )
    expect(tx.tipsShare.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.objectContaining({ hours: 8, deletedAt: null }),
      }),
    )
    expect(tx.tipsShare.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ staffId: null, name: 'WALK IN' }) }),
    )
  })

  it('revives a soft-deleted share by staffId instead of creating a new row', async () => {
    prisma.tipsPeriod.findUnique.mockImplementation(async (args: { include?: unknown }) =>
      args.include ? period([]) : { id: 'p1', venueId: 'v1', deletedAt: null },
    )
    prisma.tipsShare.findMany.mockResolvedValue([
      share({ deletedAt: new Date(), status: 'APPROVED', approvalNote: 'OLD', issuedAt: new Date() }),
    ])

    const res = await PUT(
      req({ shares: [{ staffId: 's1', name: 'ALEX CHEN', hours: 5, shareWeight: 1, sortOrder: 0 }] }),
      { params: { id: 'p1' } },
    )

    expect(res.status).toBe(200)
    expect(tx.tipsShare.create).not.toHaveBeenCalled()
    expect(tx.tipsShare.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({
        deletedAt: null,
        status: 'PLANNED',
        approvalNote: null,
        approvedAt: null,
        issuedAt: null,
        issuedById: null,
        issueNote: null,
        hours: 5,
      }),
    })
    expect(tx.tipsShare.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r1' }, data: expect.objectContaining({ name: 'ALEX CHEN' }) }),
    )
  })

  it('creates two separate manual rows when both have a null staffId', async () => {
    prisma.tipsPeriod.findUnique.mockImplementation(async (args: { include?: unknown }) =>
      args.include ? period([]) : { id: 'p1', venueId: 'v1', deletedAt: null },
    )
    prisma.tipsShare.findMany.mockResolvedValue([])

    const res = await PUT(
      req({
        shares: [
          { staffId: null, name: 'WALK IN', hours: 1, shareWeight: 1, sortOrder: 0 },
          { staffId: null, name: 'AGENCY', hours: 2, shareWeight: 1, sortOrder: 1 },
        ],
      }),
      { params: { id: 'p1' } },
    )

    expect(res.status).toBe(200)
    expect(tx.tipsShare.create).toHaveBeenCalledTimes(2)
    expect(tx.tipsShare.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: expect.objectContaining({ staffId: null, name: 'WALK IN' }) }),
    )
    expect(tx.tipsShare.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: expect.objectContaining({ staffId: null, name: 'AGENCY' }) }),
    )
  })

  it('rejects a staff member outside the period venue', async () => {
    prisma.staff.findMany.mockResolvedValue([])
    const res = await PUT(
      req({ shares: [{ staffId: 'other', name: 'X', hours: 1, shareWeight: 1, sortOrder: 0 }] }),
      { params: { id: 'p1' } },
    )
    expect(res.status).toBe(400)
    expect(tx.tipsShare.update).not.toHaveBeenCalled()
  })

  it('locks the whole period once any share is issued', async () => {
    prisma.tipsPeriod.findUnique.mockImplementation(async (args: { include?: unknown }) =>
      args.include ? period([share({ status: 'ISSUED' })]) : { id: 'p1', venueId: 'v1', deletedAt: null },
    )
    const res = await PUT(req({ shares: [] }), { params: { id: 'p1' } })
    expect(res.status).toBe(409)
    expect(prisma.tipsPeriod.update).not.toHaveBeenCalled()
  })
})
