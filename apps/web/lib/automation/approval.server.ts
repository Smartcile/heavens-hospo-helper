// Prisma half of the change-set approval (#231 Phase D1). The pure rules live
// in `change-set.ts`; this module loads a PENDING_APPROVAL set, plans the
// decision with `planChangeApproval`, and writes the per-change status plus the
// append-only audit in one transaction so a half-written decision is impossible.
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { auditEventData } from '@/lib/automation/audit'
import {
  planChangeApproval,
  type ChangeSetStatus,
} from '@/lib/automation/change-set'

export interface ApproveChangeSetInput {
  venueId: string
  changeSetId: string
  actorId: string
  approve?: readonly string[]
  reject?: readonly string[]
  note?: string | null
}

export type ApprovalErrorCode =
  | 'NOT_FOUND'
  | 'NOT_PENDING'
  | 'INVALID'
  | 'NOTHING_TO_DECIDE'

export type ApprovalOutcome =
  | { ok: true; status: ChangeSetStatus; approved: string[]; rejected: string[] }
  | { ok: false; code: ApprovalErrorCode; error: string; errors?: string[] }

function auditData(input: Parameters<typeof auditEventData>[0]) {
  return auditEventData(input) as unknown as Prisma.AutomationAuditEventUncheckedCreateInput
}

/**
 * Approves/rejects a subset of a PENDING_APPROVAL change set.
 *
 * Transition guard: only a PENDING_APPROVAL set is decidable (409 otherwise).
 * The pure plan rejects exceptions, children without an approved parent and
 * approve/reject overlaps; an invalid plan writes nothing (422). One audit
 * event records each decision and one records the set-level outcome.
 */
export async function approveChangeSet(input: ApproveChangeSetInput): Promise<ApprovalOutcome> {
  const changeSet = await prisma.automationChangeSet.findFirst({
    where: { id: input.changeSetId, venueId: input.venueId, deletedAt: null },
    include: {
      changes: {
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  })
  if (!changeSet) {
    return { ok: false, code: 'NOT_FOUND', error: 'CHANGE SET NOT FOUND' }
  }
  if (changeSet.status !== 'PENDING_APPROVAL') {
    return { ok: false, code: 'NOT_PENDING', error: 'CHANGE SET IS NOT PENDING APPROVAL' }
  }

  const approve = [...new Set(input.approve ?? [])]
  const reject = [...new Set(input.reject ?? [])]
  if (approve.length === 0 && reject.length === 0) {
    return { ok: false, code: 'NOTHING_TO_DECIDE', error: 'NOTHING TO DECIDE' }
  }

  const plan = planChangeApproval(changeSet.changes, { approve, reject })
  if (!plan.ok) {
    return {
      ok: false,
      code: 'INVALID',
      error: 'APPROVAL PLAN IS NOT VALID',
      errors: plan.errors,
    }
  }
  if (plan.approved.length === 0 && plan.rejected.length === 0) {
    return { ok: false, code: 'NOTHING_TO_DECIDE', error: 'NOTHING TO DECIDE' }
  }

  const now = new Date()
  const note = String(input.note ?? '').trim() || null
  const status = plan.status
  const approvedSet = status === 'APPROVED' || status === 'PARTIALLY_APPROVED'
  const setAction =
    status === 'REJECTED'
      ? 'CHANGE_SET_REJECTED'
      : status === 'PARTIALLY_APPROVED'
        ? 'CHANGE_SET_PARTIALLY_APPROVED'
        : status === 'PENDING_APPROVAL'
          ? 'CHANGE_SET_PARTIALLY_REVIEWED'
          : 'CHANGE_SET_APPROVED'

  await prisma.$transaction(async (tx) => {
    for (const id of plan.approved) {
      await tx.automationChange.update({
        where: { id },
        data: { status: 'APPROVED', approvedAt: now, approvedById: input.actorId },
      })
      await tx.automationAuditEvent.create({
        data: auditData({
          venueId: input.venueId,
          action: 'CHANGE_APPROVED',
          actorId: input.actorId,
          changeSetId: changeSet.id,
          changeId: id,
          before: { status: 'PENDING' },
          after: { status: 'APPROVED' },
          note,
        }),
      })
    }

    for (const id of plan.rejected) {
      await tx.automationChange.update({
        where: { id },
        data: { status: 'REJECTED' },
      })
      await tx.automationAuditEvent.create({
        data: auditData({
          venueId: input.venueId,
          action: 'CHANGE_REJECTED',
          actorId: input.actorId,
          changeSetId: changeSet.id,
          changeId: id,
          before: { status: 'PENDING' },
          after: { status: 'REJECTED' },
          note,
        }),
      })
    }

    await tx.automationChangeSet.update({
      where: { id: changeSet.id },
      data: {
        status,
        approvedAt: approvedSet ? now : null,
        approvedById: approvedSet ? input.actorId : null,
        rejectedAt: status === 'REJECTED' ? now : null,
        rejectedById: status === 'REJECTED' ? input.actorId : null,
      },
    })
    await tx.automationAuditEvent.create({
      data: auditData({
        venueId: input.venueId,
        action: setAction,
        actorId: input.actorId,
        changeSetId: changeSet.id,
        after: {
          status,
          approved: plan.approved,
          rejected: plan.rejected,
        },
        note,
      }),
    })
  })

  return { ok: true, status, approved: plan.approved, rejected: plan.rejected }
}
