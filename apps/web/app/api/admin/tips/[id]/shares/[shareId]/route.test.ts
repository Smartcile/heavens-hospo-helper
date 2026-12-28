import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, getManagerVenueId } = vi.hoisted(() => ({
  prisma: {
    tipsShare: { findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    tipsPeriod: { updateMany: vi.fn() },
    tipsShareNote: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  getManagerVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma,
  TipsShareStatus: {
    PLANNED: 'PLANNED',
    APPROVED: 'APPROVED',
    ISSUED: 'ISSUED',
    FULLY_ISSUED: 'FULLY_ISSUED',
  },
}))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/venue-scope')>()
  return { ...actual,
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, getManagerVenueId  }
})

import { PATCH } from './route'
import { staffHasPermission } from '@/lib/permissions'

const req = (body: unknown) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { id: 'p1', shareId: 'r1' } }

const share = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  tipsPeriodId: 'p1',
  status: 'PLANNED',
  tipsPeriod: { venueId: 'v1', deletedAt: null },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  // The approval transition runs in an interactive transaction; hand the
  // callback the same prisma mock.
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: typeof prisma) => Promise<unknown>)(prisma)
    }
    return Promise.all(arg as unknown[])
  })
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  getManagerVenueId.mockReturnValue(null)
  prisma.tipsShare.findFirst.mockResolvedValue(share())
  prisma.tipsShare.count.mockResolvedValue(0)
  prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })
  prisma.tipsShare.findUnique.mockResolvedValue({ id: 'r1', status: 'APPROVED' })
  prisma.tipsPeriod.updateMany.mockResolvedValue({ count: 1 })
  prisma.tipsShareNote.create.mockResolvedValue({ id: 'n1' })
})

describe('PATCH /api/admin/tips/[id]/shares/[shareId]', () => {
  it('refuses the target period venue without the action key there', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ tipsPeriod: { venueId: 'v2', deletedAt: null } }),
    )
    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v1')
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(403)
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('requires the approve grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.tips.approve')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('approves a planned share with a note and stamps the admin', async () => {
    const res = await PATCH(req({ action: 'APPROVE', note: ' CHECKED ' }), params)
    expect(res.status).toBe(200)
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'r1', status: 'PLANNED' }),
        data: expect.objectContaining({ status: 'APPROVED', approvedById: 'u1', approvalNote: 'CHECKED' }),
      }),
    )
  })

  it('404s when the share is not in the period or venue', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(null)
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(404)
  })

  it('409s when the share is not awaiting approval', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(share({ status: 'APPROVED' }))
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(409)
  })

  it('409s when a concurrent request already approved it', async () => {
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 0 })
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(409)
  })

  it('409s PERIOD IS LOCKED once any payout exists', async () => {
    prisma.tipsShare.count.mockResolvedValue(1)
    const res = await PATCH(req({ action: 'APPROVE' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('PERIOD IS LOCKED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('rejects an unsupported action', async () => {
    const res = await PATCH(req({ action: 'ISSUE' }), params)
    expect(res.status).toBe(400)
  })

  it('guards REVERT_ISSUE with performance.tips.issue, not approve', async () => {
    guardAccess.mockImplementation(async (_session, _req, key: string) =>
      key === 'performance.tips.issue'
        ? NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        : null,
    )
    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: 'WRONG TAP' }), params)
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.tips.issue')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('reverts an issued share with a reason and an audit note', async () => {
    let findFirstCalls = 0
    prisma.tipsShare.findFirst.mockImplementation(async () => {
      findFirstCalls++
      return share({
        status: 'ISSUED',
        issueNote: 'CASH',
        tipsPeriod: { venueId: 'v1', deletedAt: null },
      })
    })
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })

    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: ' MARKED BY MISTAKE ' }), params)
    expect(res.status).toBe(200)
    expect(findFirstCalls).toBe(2)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.tips.issue')
    expect(prisma.tipsShare.updateMany).toHaveBeenNthCalledWith(1, {
      where: expect.objectContaining({
        id: 'r1',
        tipsPeriodId: 'p1',
        status: { in: ['ISSUED', 'FULLY_ISSUED'] },
      }),
      data: {
        status: 'APPROVED',
        issuedAt: null,
        issuedById: null,
        issueNote: null,
      },
    })
    expect(prisma.tipsPeriod.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', fullyIssuedAt: { not: null } },
      data: { fullyIssuedAt: null },
    })
    expect(prisma.tipsShareNote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        body: 'ISSUE REVERTED TO APPROVED - MARKED BY MISTAKE (WAS: CASH)',
        source: 'MANAGER',
        authorId: 'u1',
      }),
    })
  })

  it('409s a REVERT_ISSUE on a share that is not issued', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ status: 'APPROVED', tipsPeriod: { venueId: 'v1', deletedAt: null } }),
    )
    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: 'WRONG TAP' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('SHARE IS NOT ISSUED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('400s a REVERT_ISSUE without a reason', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ status: 'ISSUED', tipsPeriod: { venueId: 'v1', deletedAt: null } }),
    )
    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: '  ' }), params)
    expect(res.status).toBe(400)
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('409s a lost REVERT_ISSUE race', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ status: 'ISSUED', tipsPeriod: { venueId: 'v1', deletedAt: null } }),
    )
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 0 })
    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: 'WRONG TAP' }), params)
    expect(res.status).toBe(409)
    expect(prisma.tipsShareNote.create).not.toHaveBeenCalled()
  })

  it('403s a manager reverting another venue\u2019s share', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v2' } })
    getManagerVenueId.mockReturnValue('v2')
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ status: 'ISSUED', tipsPeriod: { venueId: 'v1', deletedAt: null } }),
    )
    const res = await PATCH(req({ action: 'REVERT_ISSUE', reason: 'WRONG TAP' }), params)
    expect(res.status).toBe(403)
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })
})
