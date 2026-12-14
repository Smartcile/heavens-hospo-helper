import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    tipsShare: { count: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    tipsPeriod: { updateMany: vi.fn() },
    tipsShareNote: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@hospo-ops/db', () => ({
  prisma,
  TipsShareStatus: {
    PLANNED: 'PLANNED',
    APPROVED: 'APPROVED',
    ISSUED: 'ISSUED',
    FULLY_ISSUED: 'FULLY_ISSUED',
  },
}))

import {
  approveAllTipsShares,
  approveTipsShareRow,
  buildTipsPeriodPayload,
  maybeFullyIssuePeriod,
  revertTipsShareIssue,
  tipsPeriodHasIssuedShares,
} from './tips.server'

beforeEach(() => {
  vi.clearAllMocks()
  // Supports both transaction forms used in this file: the array form
  // (`maybeFullyIssuePeriod`) and the interactive callback form (approval).
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: typeof prisma) => Promise<unknown>)(prisma)
    }
    if (Array.isArray(arg)) return Promise.all(arg)
    throw new Error('unexpected transaction argument')
  })
  prisma.tipsShare.updateMany.mockResolvedValue({ count: 2 })
  prisma.tipsPeriod.updateMany.mockResolvedValue({ count: 1 })
})

describe('maybeFullyIssuePeriod', () => {
  it('auto-finalises only when every live share is issued', async () => {
    prisma.tipsShare.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(2)

    await expect(maybeFullyIssuePeriod('p1')).resolves.toBe(true)
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledWith({
      where: { tipsPeriodId: 'p1', deletedAt: null, status: 'ISSUED' },
      data: { status: 'FULLY_ISSUED' },
    })
    expect(prisma.tipsPeriod.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', fullyIssuedAt: null },
      data: { fullyIssuedAt: expect.any(Date) },
    })
  })

  it('does nothing while a share is still outstanding', async () => {
    prisma.tipsShare.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
    await expect(maybeFullyIssuePeriod('p1')).resolves.toBe(false)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('does nothing for a period with no shares', async () => {
    prisma.tipsShare.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(0)
    await expect(maybeFullyIssuePeriod('p1')).resolves.toBe(false)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('tipsPeriodHasIssuedShares', () => {
  it('is true once any live share is ISSUED or FULLY_ISSUED', async () => {
    prisma.tipsShare.count.mockResolvedValue(1)
    await expect(tipsPeriodHasIssuedShares('p1')).resolves.toBe(true)
    expect(prisma.tipsShare.count).toHaveBeenCalledWith({
      where: {
        tipsPeriodId: 'p1',
        deletedAt: null,
        status: { in: ['ISSUED', 'FULLY_ISSUED'] },
      },
    })
  })

  it('is false while every share is still planned/approved', async () => {
    prisma.tipsShare.count.mockResolvedValue(0)
    await expect(tipsPeriodHasIssuedShares('p1')).resolves.toBe(false)
  })
})

describe('approveTipsShareRow', () => {
  const input = { tipsPeriodId: 'p1', shareId: 'r1', approvedById: 's1', note: 'CASH' }

  it('refuses to approve once any payout exists', async () => {
    prisma.tipsShare.count.mockResolvedValue(1)
    await expect(approveTipsShareRow(input)).resolves.toBe('LOCKED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('approves only a PLANNED row and stamps the actor + note', async () => {
    prisma.tipsShare.count.mockResolvedValue(0)
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })
    await expect(approveTipsShareRow(input)).resolves.toBe('APPROVED')
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'r1',
        tipsPeriodId: 'p1',
        status: 'PLANNED',
        deletedAt: null,
      }),
      data: expect.objectContaining({
        status: 'APPROVED',
        approvedById: 's1',
        approvalNote: 'CASH',
        approvedAt: expect.any(Date),
      }),
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('reports a lost race as NOT_PLANNED', async () => {
    prisma.tipsShare.count.mockResolvedValue(0)
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 0 })
    await expect(approveTipsShareRow(input)).resolves.toBe('NOT_PLANNED')
  })
})

describe('approveAllTipsShares', () => {
  const input = { tipsPeriodId: 'p1', approvedById: 's1', note: 'BULK' }

  it('refuses the whole period once any payout exists', async () => {
    prisma.tipsShare.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1)
    await expect(approveAllTipsShares(input)).resolves.toEqual({
      locked: true,
      approved: 0,
      skipped: 0,
    })
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })

  it('approves only PLANNED rows and counts the rest as skipped', async () => {
    prisma.tipsShare.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0)
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 2 })
    await expect(approveAllTipsShares(input)).resolves.toEqual({
      locked: false,
      approved: 2,
      skipped: 1,
    })
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledWith({
      where: { tipsPeriodId: 'p1', deletedAt: null, status: 'PLANNED' },
      data: expect.objectContaining({
        status: 'APPROVED',
        approvedById: 's1',
        approvalNote: 'BULK',
        approvedAt: expect.any(Date),
      }),
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('is idempotent on a double tap — 200 with everything skipped', async () => {
    prisma.tipsShare.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 0 })
    await expect(approveAllTipsShares(input)).resolves.toEqual({
      locked: false,
      approved: 0,
      skipped: 2,
    })
  })
})

describe('revertTipsShareIssue', () => {
  const input = { tipsPeriodId: 'p1', shareId: 'r1', actionById: 's1', reason: 'MARKED BY MISTAKE' }

  it('moves an issued share back to APPROVED and clears its issue stamps', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'ISSUED',
      issueNote: 'CASH',
      tipsPeriod: { venueId: 'v1' },
    })
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })
    prisma.tipsShareNote.create.mockResolvedValue({ id: 'n1' })

    await expect(revertTipsShareIssue(input)).resolves.toBe('REVERTED')

    expect(prisma.tipsShare.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'r1',
        tipsPeriodId: 'p1',
        deletedAt: null,
        tipsPeriod: { deletedAt: null },
      },
      select: expect.any(Object),
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.tipsShare.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'r1',
        tipsPeriodId: 'p1',
        deletedAt: null,
        status: { in: ['ISSUED', 'FULLY_ISSUED'] },
      },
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
        venueId: 'v1',
        tipsPeriodId: 'p1',
        tipsShareId: 'r1',
        body: 'ISSUE REVERTED TO APPROVED - MARKED BY MISTAKE (WAS: CASH)',
        source: 'MANAGER',
        authorId: 's1',
      }),
    })
  })

  it('demotes the other FULLY_ISSUED rows to ISSUED and clears the stamp', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'FULLY_ISSUED',
      issueNote: null,
      tipsPeriod: { venueId: 'v1' },
    })
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })
    prisma.tipsShareNote.create.mockResolvedValue({ id: 'n1' })

    await expect(revertTipsShareIssue(input)).resolves.toBe('REVERTED')

    expect(prisma.tipsShare.updateMany).toHaveBeenNthCalledWith(2, {
      where: { tipsPeriodId: 'p1', deletedAt: null, status: 'FULLY_ISSUED' },
      data: { status: 'ISSUED' },
    })
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledTimes(2)
    // No previous issue note means no "(WAS: ...)" suffix.
    expect(prisma.tipsShareNote.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        body: 'ISSUE REVERTED TO APPROVED - MARKED BY MISTAKE',
      }),
    })
  })

  it('leaves other ISSUED rows alone on a partially-issued period', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'ISSUED',
      issueNote: null,
      tipsPeriod: { venueId: 'v1' },
    })
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 1 })
    prisma.tipsShareNote.create.mockResolvedValue({ id: 'n1' })

    await revertTipsShareIssue(input)

    // Only FULLY_ISSUED siblings are touched — other ISSUED payouts stay paid.
    expect(prisma.tipsShare.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ status: 'FULLY_ISSUED' }),
      }),
    )
  })

  it('reports a lost race as NOT_ISSUED without writing a note', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'ISSUED',
      issueNote: null,
      tipsPeriod: { venueId: 'v1' },
    })
    prisma.tipsShare.updateMany.mockResolvedValue({ count: 0 })

    await expect(revertTipsShareIssue(input)).resolves.toBe('NOT_ISSUED')
    // Only the failed conditional target write ran — no sibling demotion.
    expect(prisma.tipsShare.updateMany).toHaveBeenCalledTimes(1)
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'ISSUED' } }),
    )
    expect(prisma.tipsShareNote.create).not.toHaveBeenCalled()
    expect(prisma.tipsPeriod.updateMany).not.toHaveBeenCalled()
  })

  it('refuses a period that was soft-deleted inside the transaction', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'ISSUED',
      issueNote: null,
      tipsPeriod: { venueId: 'v1', deletedAt: new Date() },
    })

    await expect(revertTipsShareIssue(input)).resolves.toBe('NOT_ISSUED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
    expect(prisma.tipsShareNote.create).not.toHaveBeenCalled()
  })

  it('refuses a row that is not issued', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue({
      id: 'r1',
      status: 'APPROVED',
      issueNote: null,
      tipsPeriod: { venueId: 'v1' },
    })

    await expect(revertTipsShareIssue(input)).resolves.toBe('NOT_ISSUED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
    expect(prisma.tipsShareNote.create).not.toHaveBeenCalled()
  })

  it('reports a missing share as NOT_ISSUED', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(null)
    await expect(revertTipsShareIssue(input)).resolves.toBe('NOT_ISSUED')
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
  })
})

describe('buildTipsPeriodPayload', () => {
  it('derives cash-rounded amounts and progress from the live rows', () => {
    const payload = buildTipsPeriodPayload({
      id: 'p1',
      venueId: 'v1',
      label: 'FEB',
      fromDate: new Date('2026-02-01T00:00:00.000Z'),
      toDate: new Date('2026-02-28T00:00:00.000Z'),
      cashCounts: { '0.2': 0 },
      posTotal: 100,
      notes: null,
      fullyIssuedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      shares: [
        {
          id: 'r1',
          staffId: 's1',
          name: 'A',
          hours: 1,
          shareWeight: 1,
          sortOrder: 0,
          status: 'APPROVED',
          approvalNote: null,
          issueNote: null,
          approvedAt: null,
          issuedAt: null,
          deletedAt: null,
        },
        {
          id: 'r2',
          staffId: null,
          name: 'B',
          hours: 1,
          shareWeight: 1,
          sortOrder: 1,
          status: 'PLANNED',
          approvalNote: null,
          issueNote: null,
          approvedAt: null,
          issuedAt: null,
          deletedAt: null,
        },
        {
          id: 'r3',
          staffId: null,
          name: 'DELETED',
          hours: 1,
          shareWeight: 1,
          sortOrder: 2,
          status: 'PLANNED',
          approvalNote: null,
          issueNote: null,
          approvedAt: null,
          issuedAt: null,
          deletedAt: new Date(),
        },
      ],
    })

    expect(payload.poolTotal).toBe(100)
    expect(payload.shares).toHaveLength(2)
    expect(payload.shares[0].amount).toBe(50)
    expect(payload.progress).toMatchObject({ total: 2, approved: 1, planned: 1 })
  })

  it('self-heals an all-issued period that was never stamped FULLY_ISSUED', () => {
    const base = {
      id: 'p1',
      venueId: 'v1',
      label: 'FEB',
      fromDate: new Date('2026-02-01T00:00:00.000Z'),
      toDate: new Date('2026-02-28T00:00:00.000Z'),
      cashCounts: {},
      posTotal: 100,
      notes: null,
      fullyIssuedAt: null,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
      updatedAt: new Date('2026-03-01T00:00:00.000Z'),
      deletedAt: null,
    }
    const issued = {
      id: 'r1',
      staffId: 's1',
      name: 'A',
      hours: 1,
      shareWeight: 1,
      sortOrder: 0,
      status: 'ISSUED' as const,
      approvalNote: null,
      issueNote: null,
      approvedAt: null,
      issuedAt: new Date(),
      deletedAt: null,
    }

    const payload = buildTipsPeriodPayload({ ...base, shares: [issued, { ...issued, id: 'r2' }] })

    expect(payload.fullyIssuedAt).toBe(base.updatedAt)
    expect(payload.shares.map((s) => s.status)).toEqual(['FULLY_ISSUED', 'FULLY_ISSUED'])
    expect(payload.progress).toMatchObject({ stage: 'FULLY_ISSUED', complete: true, percent: 100 })
  })
})

describe('buildTipsPeriodPayload note counts', () => {
  const base = {
    id: 'p1',
    venueId: 'v1',
    label: 'FEB',
    fromDate: new Date('2026-02-01T00:00:00.000Z'),
    toDate: new Date('2026-02-28T00:00:00.000Z'),
    cashCounts: {},
    posTotal: 100,
    notes: null,
    fullyIssuedAt: null,
    createdAt: new Date('2026-02-01T00:00:00.000Z'),
    updatedAt: new Date('2026-03-01T00:00:00.000Z'),
    deletedAt: null,
  }
  const share = {
    id: 'r1',
    staffId: 's1',
    name: 'A',
    hours: 1,
    shareWeight: 1,
    sortOrder: 0,
    status: 'PLANNED' as const,
    approvalNote: null,
    issueNote: null,
    approvedAt: null,
    issuedAt: null,
    deletedAt: null,
  }

  it('passes a live note count through when the read included _count', () => {
    const payload = buildTipsPeriodPayload({ ...base, shares: [{ ...share, _count: { notes: 2 } }] })
    expect(payload.shares[0].noteCount).toBe(2)
  })

  it('omits noteCount entirely when the read did not ask for it', () => {
    const payload = buildTipsPeriodPayload({ ...base, shares: [share] })
    expect(payload.shares[0].noteCount).toBeUndefined()
  })
})
