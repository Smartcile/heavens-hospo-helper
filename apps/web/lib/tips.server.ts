import { prisma, TipsShareStatus } from '@hospo-ops/db'
import {
  canRevertTipsShareIssue,
  cashTotalOf,
  tipsProgress,
  totalTips,
  valueTipsShares,
  type CashCounts,
  type TipsShareRow,
  type TipsShareStatusValue,
  type TipsShareValue,
} from './tips'

interface StoredTipsShare {
  id: string
  staffId: string | null
  name: string
  hours: number
  shareWeight: number
  sortOrder: number
  status: TipsShareStatus
  approvalNote: string | null
  issueNote: string | null
  approvedAt: Date | null
  issuedAt: Date | null
  deletedAt: Date | null
  /** Present only when the caller asked for the live note count. */
  _count?: { notes: number }
  /** Present only when the caller joined the staff member's department. */
  staff?: { department: { name: string } | null } | null
}

interface StoredTipsPeriod {
  id: string
  venueId: string
  label: string | null
  fromDate: Date
  toDate: Date
  cashCounts: unknown
  posTotal: number
  notes: string | null
  fullyIssuedAt: Date | null
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  shares: StoredTipsShare[]
}

export interface TipsPeriodPayload extends Omit<StoredTipsPeriod, 'shares'> {
  poolTotal: number
  shares: TipsShareValue[]
  progress: ReturnType<typeof tipsProgress>
}

function rowFromStored(share: StoredTipsShare): TipsShareRow {
  const row: TipsShareRow = {
    id: share.id,
    staffId: share.staffId,
    name: share.name,
    hours: share.hours,
    shareWeight: share.shareWeight,
    sortOrder: share.sortOrder,
    status: share.status as TipsShareStatusValue,
    approvalNote: share.approvalNote,
    issueNote: share.issueNote,
    approvedAt: share.approvedAt,
    issuedAt: share.issuedAt,
    departmentName: share.staff?.department?.name ?? null,
  }
  // The payload only carries a live note count when the read included
  // `_count.notes`; a caller that did not ask for it sees no change.
  if (share._count) row.noteCount = share._count.notes
  return row
}

/** The accrued pool = counted cash + the EFTPOS/POS holding figure. */
export function poolTotalOf(period: { cashCounts: unknown; posTotal: number }): number {
  return totalTips(cashTotalOf(period.cashCounts as CashCounts), period.posTotal)
}

/** Shape one period for an API response, with derived amounts + progress. */
export function buildTipsPeriodPayload(period: StoredTipsPeriod): TipsPeriodPayload {
  const live = period.shares
    .filter((s) => !s.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))

  // Read-time self-heal: if every live share is already ISSUED but the period
  // was never stamped (e.g. a crash after the last issue), present it as
  // FULLY_ISSUED. This is display-only - the period is already locked, so no
  // write is needed and a stubborn DB can never leave the board stuck.
  const allIssued =
    live.length > 0 && live.every((s) => (s.status as string) === 'ISSUED')
  const effective = allIssued
    ? live.map((s) => ({ ...s, status: 'FULLY_ISSUED' as TipsShareStatus }))
    : live

  const poolTotal = poolTotalOf(period)
  const shares = valueTipsShares(poolTotal, effective.map(rowFromStored))
  return {
    ...period,
    fullyIssuedAt: period.fullyIssuedAt ?? (allIssued ? period.updatedAt : null),
    shares,
    poolTotal,
    progress: tipsProgress(shares),
  }
}

/**
 * True when any live share in the period has been paid out. Mirrors
 * `isTipsPeriodLocked` in `lib/tips.ts` — approval after the first payout is a
 * 409 so a paid person can never be un-approved or re-approved by a stale phone.
 *
 * This is the standalone read (dashboard/other callers). The approval writes
 * below repeat the check inside their own transaction so a payout cannot slip
 * in between the check and the write.
 */
export async function tipsPeriodHasIssuedShares(tipsPeriodId: string): Promise<boolean> {
  const count = await prisma.tipsShare.count({
    where: {
      tipsPeriodId,
      deletedAt: null,
      status: { in: [TipsShareStatus.ISSUED, TipsShareStatus.FULLY_ISSUED] },
    },
  })
  return count > 0
}

export type ApproveTipsShareOutcome = 'APPROVED' | 'LOCKED' | 'NOT_PLANNED'

/**
 * Approve one PLANNED share (shared by the admin PATCH and the worker route).
 * The lock check and the conditional update run in one transaction, so a payout
 * cannot land between them; a second tap is a clean NOT_PLANNED rather than a
 * second approval.
 */
export async function approveTipsShareRow(input: {
  tipsPeriodId: string
  shareId: string
  approvedById: string
  note: string | null
}): Promise<ApproveTipsShareOutcome> {
  return prisma.$transaction(async (tx) => {
    const issued = await tx.tipsShare.count({
      where: {
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        status: { in: [TipsShareStatus.ISSUED, TipsShareStatus.FULLY_ISSUED] },
      },
    })
    if (issued > 0) return 'LOCKED'

    const updated = await tx.tipsShare.updateMany({
      where: {
        id: input.shareId,
        tipsPeriodId: input.tipsPeriodId,
        status: TipsShareStatus.PLANNED,
        deletedAt: null,
      },
      data: {
        status: TipsShareStatus.APPROVED,
        approvedAt: new Date(),
        approvedById: input.approvedById,
        approvalNote: input.note,
      },
    })
    return updated.count > 0 ? 'APPROVED' : 'NOT_PLANNED'
  })
}

/**
 * Approve every PLANNED share in a period (the phone's APPROVE ALL). The lock
 * check and the write run in one transaction; a locked period refuses the whole
 * action, issued rows are never touched, and a double tap returns
 * `approved: 0` with the already-approved rows counted as skipped.
 */
export async function approveAllTipsShares(input: {
  tipsPeriodId: string
  approvedById: string
  note: string | null
}): Promise<{ locked: boolean; approved: number; skipped: number }> {
  return prisma.$transaction(async (tx) => {
    const live = await tx.tipsShare.count({
      where: { tipsPeriodId: input.tipsPeriodId, deletedAt: null },
    })
    const issued = await tx.tipsShare.count({
      where: {
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        status: { in: [TipsShareStatus.ISSUED, TipsShareStatus.FULLY_ISSUED] },
      },
    })
    if (issued > 0) return { locked: true, approved: 0, skipped: 0 }

    const updated = await tx.tipsShare.updateMany({
      where: {
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        status: TipsShareStatus.PLANNED,
      },
      data: {
        status: TipsShareStatus.APPROVED,
        approvedAt: new Date(),
        approvedById: input.approvedById,
        approvalNote: input.note,
      },
    })
    return { locked: false, approved: updated.count, skipped: Math.max(0, live - updated.count) }
  })
}

/**
 * Automatic FULLY_ISSUED: once every live row is ISSUED (or already
 * FULLY_ISSUED) and at least one row exists, stamp the whole period. Called
 * after an issue; safe to re-run and safe under a double tap because it only
 * flips rows that are still ISSUED.
 */
export async function maybeFullyIssuePeriod(tipsPeriodId: string): Promise<boolean> {
  const [total, outstanding, issued] = await Promise.all([
    prisma.tipsShare.count({ where: { tipsPeriodId, deletedAt: null } }),
    prisma.tipsShare.count({
      where: {
        tipsPeriodId,
        deletedAt: null,
        status: { notIn: [TipsShareStatus.ISSUED, TipsShareStatus.FULLY_ISSUED] },
      },
    }),
    prisma.tipsShare.count({
      where: { tipsPeriodId, deletedAt: null, status: TipsShareStatus.ISSUED },
    }),
  ])
  if (total === 0 || outstanding > 0 || issued === 0) return false

  const now = new Date()
  await prisma.$transaction([
    prisma.tipsShare.updateMany({
      where: { tipsPeriodId, deletedAt: null, status: TipsShareStatus.ISSUED },
      data: { status: TipsShareStatus.FULLY_ISSUED },
    }),
    prisma.tipsPeriod.updateMany({
      where: { id: tipsPeriodId, fullyIssuedAt: null },
      data: { fullyIssuedAt: now },
    }),
  ])
  return true
}

export type RevertTipsShareOutcome = 'REVERTED' | 'NOT_ISSUED'

/**
 * Revert an accidental MARK ISSUED back to APPROVED (#345). Shared by the worker
 * route and the admin PATCH so both enforce the same rules:
 *
 * - only a live ISSUED / FULLY_ISSUED row moves; a lost race or a double tap is
 *   a clean NOT_ISSUED (409 in the routes), never a second revert;
 * - the target row's issue stamps are cleared and the reason is written to its
 *   existing note thread (the audit) — money, hours and weights are untouched;
 * - a fully-issued period is demoted: every other live FULLY_ISSUED row goes
 *   back to ISSUED and `fullyIssuedAt` is cleared, so re-issuing the last person
 *   re-runs `maybeFullyIssuePeriod()`. A still-partially-issued period keeps its
 *   other ISSUED rows exactly as they are.
 *
 * Everything runs in one interactive transaction: the read (status + previous
 * issue note) and the conditional writes cannot interleave with another revert
 * or an issue.
 */
export async function revertTipsShareIssue(input: {
  tipsPeriodId: string
  shareId: string
  actionById: string
  reason: string
}): Promise<RevertTipsShareOutcome> {
  return prisma.$transaction(async (tx) => {
    const share = await tx.tipsShare.findFirst({
      where: {
        id: input.shareId,
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        // A period soft-deleted between the route check and this transaction
        // must not be reverted (the route only guards its own earlier read).
        tipsPeriod: { deletedAt: null },
      },
      select: {
        id: true,
        status: true,
        issueNote: true,
        tipsPeriod: { select: { venueId: true, deletedAt: true } },
      },
    })
    if (
      !share ||
      share.tipsPeriod.deletedAt ||
      !canRevertTipsShareIssue(share.status as TipsShareStatusValue)
    ) {
      return 'NOT_ISSUED'
    }

    const updated = await tx.tipsShare.updateMany({
      where: {
        id: input.shareId,
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        status: { in: [TipsShareStatus.ISSUED, TipsShareStatus.FULLY_ISSUED] },
      },
      data: {
        status: TipsShareStatus.APPROVED,
        issuedAt: null,
        issuedById: null,
        issueNote: null,
      },
    })
    if (updated.count === 0) return 'NOT_ISSUED'

    // A fully-issued period no longer is one: demote the remaining siblings so
    // the stage reads ISSUED (not complete) and re-issuing re-finalises.
    await tx.tipsShare.updateMany({
      where: {
        tipsPeriodId: input.tipsPeriodId,
        deletedAt: null,
        status: TipsShareStatus.FULLY_ISSUED,
      },
      data: { status: TipsShareStatus.ISSUED },
    })
    await tx.tipsPeriod.updateMany({
      where: { id: input.tipsPeriodId, fullyIssuedAt: { not: null } },
      data: { fullyIssuedAt: null },
    })

    const body = [`ISSUE REVERTED TO APPROVED - ${input.reason}`]
    if (share.issueNote && share.issueNote.trim()) {
      body.push(`(WAS: ${share.issueNote.trim()})`)
    }
    await tx.tipsShareNote.create({
      data: {
        venueId: share.tipsPeriod.venueId,
        tipsPeriodId: input.tipsPeriodId,
        tipsShareId: input.shareId,
        body: body.join(' '),
        source: 'MANAGER',
        authorId: input.actionById,
      },
    })

    return 'REVERTED'
  })
}
