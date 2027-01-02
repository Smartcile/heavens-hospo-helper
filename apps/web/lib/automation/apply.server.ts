// Verified apply for supplier-document automation (#231 Phase E1).
//
// Applies only APPROVED invoice-CREATE changes from an APPROVED /
// PARTIALLY_APPROVED change set:
//   claim the record -> write in ONE transaction -> re-read -> verify -> audit.
// A verification mismatch is reported and the change is marked FAILED; it is
// never retried, because the commit is real and a person has to inspect it.
// Re-applying a settled set is a no-op; an invoice that already exists from an
// earlier attempt is verified and adopted (idempotent by the unique invoice
// number and the change's external key).
import { prisma } from '@hospo-ops/db'
import type { AutomationTargetKind, Prisma } from '@hospo-ops/db'
import { auditEventData } from '@/lib/automation/audit'
import type { ChangeSetStatus } from '@/lib/automation/change-set'
import { invoiceCreateLockKey, planClaim, type ClaimLike } from '@/lib/automation/lock'
import type { SupplierInvoiceCommitResult } from '@/lib/automation/supplier-invoice-commit.server'
import { commitSupplierInvoice, type InvoiceCommitLine } from '@/lib/automation/supplier-invoice-commit.server'
import { verifyInvoiceState } from '@/lib/automation/verify'

export type ApplyChangeStatus = 'APPLIED' | 'FAILED' | 'BLOCKED'

export interface ApplyChangeResult {
  changeId: string
  targetKind: string
  status: ApplyChangeStatus
  verified: boolean
  idempotent?: boolean
  invoiceId?: string
  error?: string
  mismatches?: string[]
}

export type ApplyOutcomeCode =
  | 'APPLIED'
  | 'PARTIALLY_APPLIED'
  | 'ALREADY_APPLIED'
  | 'NOT_FOUND'
  | 'NOT_APPROVED'
  | 'NOTHING_APPROVED'
  | 'RECORD_CLAIMED'

export interface ApplyOutcome {
  ok: boolean
  code: ApplyOutcomeCode
  status?: ChangeSetStatus
  error?: string
  conflicts?: string[]
  results: ApplyChangeResult[]
}

export interface ApplyChangeSetInput {
  venueId: string
  changeSetId: string
  actorId: string
}

interface ChangeForApply {
  id: string
  changeSetId: string
  targetKind: AutomationTargetKind
  targetRecordId: string | null
  externalKey: string | null
  action: string
  afterJson: unknown
}

interface InvoiceAfterState {
  supplierId: string
  number: string
  purchaseOrderId: string | null
  fileUrl: string | null
  invoiceDate: string | null
  dueDate: string | null
  currency: string | null
  notes: string | null
  pricesIncludeTax: boolean
  lines: InvoiceCommitLine[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function parseInvoiceAfter(afterJson: unknown): InvoiceAfterState | null {
  const after = asRecord(afterJson)
  if (!after) return null
  const supplierId = asText(after.supplierId)
  const number = asText(after.number)
  if (!supplierId || !number) return null
  const lines = Array.isArray(after.lines)
    ? (after.lines.filter((line) => !!asRecord(line)) as InvoiceCommitLine[])
    : []
  return {
    supplierId,
    number,
    purchaseOrderId: asText(after.purchaseOrderId),
    fileUrl: asText(after.fileUrl),
    invoiceDate: asText(after.invoiceDate),
    dueDate: asText(after.dueDate),
    currency: asText(after.currency),
    notes: asText(after.notes),
    // Older change sets never proposed the flag: default to exclusive (false).
    pricesIncludeTax: after.pricesIncludeTax === true,
    lines,
  }
}

/**
 * The lock key a change is claimed by. A stored external key wins (it is the
 * stable idempotency key); otherwise it is derived from the approved invoice.
 */
export function applyLockKeyForChange(change: {
  id: string
  externalKey: string | null
  afterJson: unknown
  targetKind: string
}): string {
  const externalKey = asText(change.externalKey)
  if (externalKey) return externalKey
  const after = parseInvoiceAfter(change.afterJson)
  if (after && change.targetKind === 'SUPPLIER_INVOICE') {
    return invoiceCreateLockKey(after.supplierId, after.number)
  }
  return `change:${change.id}`
}

function auditData(
  input: Parameters<typeof auditEventData>[0],
): Prisma.AutomationAuditEventUncheckedCreateInput {
  return auditEventData(input) as unknown as Prisma.AutomationAuditEventUncheckedCreateInput
}

async function writeAudit(changeSetId: string, input: Parameters<typeof auditEventData>[0]) {
  await prisma.automationAuditEvent.create({
    data: auditData({ ...input, changeSetId }),
  })
}

async function loadInvoice(venueId: string, supplierId: string, number: string) {
  return prisma.supplierInvoice.findFirst({
    where: { venueId, supplierId, number },
    include: { lines: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } } },
  })
}

async function markChangeFailed(
  change: ChangeForApply,
  actorId: string,
  venueId: string,
  errorCode: string,
  extra: { invoiceId?: string; mismatches?: string[] } = {},
): Promise<ApplyChangeResult> {
  await prisma.automationChange.update({
    where: { id: change.id },
    data: { status: 'FAILED' },
  })
  await writeAudit(change.changeSetId, {
    venueId,
    action: extra.mismatches ? 'CHANGE_VERIFY_FAILED' : 'CHANGE_FAILED',
    actorId,
    changeId: change.id,
    before: { status: 'APPROVED' },
    after: {
      status: 'FAILED',
      errorCode,
      ...(extra.invoiceId ? { invoiceId: extra.invoiceId } : {}),
      ...(extra.mismatches ? { mismatches: extra.mismatches } : {}),
    },
    note: errorCode,
  })
  return {
    changeId: change.id,
    targetKind: change.targetKind,
    status: 'FAILED',
    verified: false,
    ...(extra.invoiceId ? { invoiceId: extra.invoiceId } : {}),
    error: errorCode,
    ...(extra.mismatches ? { mismatches: extra.mismatches } : {}),
  }
}

async function markChangeApplied(
  change: ChangeForApply,
  actorId: string,
  venueId: string,
  invoiceId: string,
  idempotent: boolean,
): Promise<ApplyChangeResult> {
  const now = new Date()
  await prisma.automationChange.update({
    where: { id: change.id },
    data: { status: 'APPLIED', appliedAt: now },
  })
  await writeAudit(change.changeSetId, {
    venueId,
    action: 'CHANGE_APPLIED',
    actorId,
    changeId: change.id,
    before: { status: 'APPROVED' },
    after: { status: 'APPLIED', invoiceId, verified: true, idempotent },
    note: idempotent ? 'IDEMPOTENT APPLY — INVOICE ALREADY MATCHED' : 'VERIFIED AFTER RE-READ',
  })
  return {
    changeId: change.id,
    targetKind: change.targetKind,
    status: 'APPLIED',
    verified: true,
    ...(idempotent ? { idempotent: true } : {}),
    invoiceId,
  }
}

async function acquireClaim(input: {
  venueId: string
  lockKey: string
  change: ChangeForApply
  actorId: string
}): Promise<boolean> {
  const existing = await prisma.automationRecordClaim.findUnique({
    where: { venueId_lockKey: { venueId: input.venueId, lockKey: input.lockKey } },
  })
  const plan = planClaim(existing as ClaimLike | null)
  if (plan.action === 'BLOCKED') return false

  const data = {
    targetKind: input.change.targetKind,
    targetRecordId: input.change.targetRecordId,
    changeId: input.change.id,
    acquiredById: input.actorId,
    acquiredAt: new Date(),
    expiresAt: plan.expiresAt,
    releasedAt: null,
    deletedAt: null,
  }
  try {
    if (existing) {
      await prisma.automationRecordClaim.update({ where: { id: existing.id }, data })
    } else {
      await prisma.automationRecordClaim.create({
        data: { venueId: input.venueId, lockKey: input.lockKey, ...data },
      })
    }
  } catch {
    return false
  }

  await writeAudit(input.change.changeSetId, {
    venueId: input.venueId,
    action: existing ? 'RECORD_RECLAIMED' : 'RECORD_CLAIMED',
    actorId: input.actorId,
    changeId: input.change.id,
    note: input.lockKey,
  })
  return true
}

async function releaseClaim(input: {
  venueId: string
  lockKey: string
  change: ChangeForApply
  actorId: string
}) {
  await prisma.automationRecordClaim.updateMany({
    where: { venueId: input.venueId, lockKey: input.lockKey },
    data: { releasedAt: new Date() },
  })
  await writeAudit(input.change.changeSetId, {
    venueId: input.venueId,
    action: 'RECORD_RELEASED',
    actorId: input.actorId,
    changeId: input.change.id,
    note: input.lockKey,
  })
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

async function applyInvoiceChange(input: {
  venueId: string
  change: ChangeForApply
  actorId: string
}): Promise<ApplyChangeResult> {
  const { change, venueId, actorId } = input

  if (change.targetKind !== 'SUPPLIER_INVOICE' || change.action !== 'CREATE') {
    return markChangeFailed(change, actorId, venueId, 'UNSUPPORTED_CHANGE')
  }

  const after = parseInvoiceAfter(change.afterJson)
  if (!after) {
    return markChangeFailed(change, actorId, venueId, 'INVALID_AFTER_STATE')
  }

  // A previous attempt may have committed the invoice but failed before the
  // change was stamped APPLIED. Adopt it only if it is live and matches the
  // approved state.
  const existing = await loadInvoice(venueId, after.supplierId, after.number)
  if (existing) {
    if (existing.deletedAt) {
      return markChangeFailed(change, actorId, venueId, 'INVOICE NUMBER ALREADY EXISTS', {
        invoiceId: existing.id,
      })
    }
    const verification = verifyInvoiceState(change.afterJson, existing)
    if (verification.ok) {
      return markChangeApplied(change, actorId, venueId, existing.id, true)
    }
    return markChangeFailed(change, actorId, venueId, 'INVOICE NUMBER ALREADY EXISTS', {
      invoiceId: existing.id,
      mismatches: verification.mismatches,
    })
  }

  let commit: SupplierInvoiceCommitResult
  try {
    commit = await prisma.$transaction((tx) =>
      commitSupplierInvoice(
        {
          venueId,
          supplierId: after.supplierId,
          purchaseOrderId: after.purchaseOrderId,
          fileUrl: after.fileUrl,
          header: {
            invoiceNumber: after.number,
            invoiceDate: after.invoiceDate,
            dueDate: after.dueDate,
            currency: after.currency,
            notes: after.notes,
          },
          lines: after.lines,
          pricesIncludeTax: after.pricesIncludeTax,
        },
        { tx },
      ),
    )
  } catch (error) {
    if (isUniqueViolation(error)) {
      // The unique (venueId, supplierId, number) guard fired between our
      // pre-check and the write. Adopt the row only if it matches.
      const raced = await loadInvoice(venueId, after.supplierId, after.number)
      if (raced && !raced.deletedAt) {
        const verification = verifyInvoiceState(change.afterJson, raced)
        if (verification.ok) {
          return markChangeApplied(change, actorId, venueId, raced.id, true)
        }
        return markChangeFailed(change, actorId, venueId, 'INVOICE NUMBER ALREADY EXISTS', {
          invoiceId: raced.id,
          mismatches: verification.mismatches,
        })
      }
    }
    return markChangeFailed(change, actorId, venueId, 'WRITE_FAILED')
  }

  if (!commit.ok) {
    if (commit.status === 409) {
      // Lost a race with another writer: re-read and adopt it only if it is
      // live and matches.
      const raced = await loadInvoice(venueId, after.supplierId, after.number)
      if (raced && !raced.deletedAt) {
        const verification = verifyInvoiceState(change.afterJson, raced)
        if (verification.ok) {
          return markChangeApplied(change, actorId, venueId, raced.id, true)
        }
        return markChangeFailed(change, actorId, venueId, 'INVOICE NUMBER ALREADY EXISTS', {
          invoiceId: raced.id,
          mismatches: verification.mismatches,
        })
      }
    }
    return markChangeFailed(change, actorId, venueId, commit.error)
  }

  const written = await loadInvoice(venueId, after.supplierId, after.number)
  if (!written) {
    return markChangeFailed(change, actorId, venueId, 'WRITE_NOT_FOUND')
  }

  const verification = verifyInvoiceState(change.afterJson, written)
  if (!verification.ok) {
    // Never retry: the commit is real. Report the mismatch truthfully.
    return markChangeFailed(change, actorId, venueId, 'VERIFICATION FAILED', {
      invoiceId: written.id,
      mismatches: verification.mismatches,
    })
  }

  return markChangeApplied(change, actorId, venueId, written.id, false)
}

/**
 * Applies the approved invoice-CREATE changes in a change set.
 *
 * Preconditions are checked before any write:
 * - the set exists in the venue (404),
 * - it is APPROVED / PARTIALLY_APPROVED (409; APPLIED is a no-op),
 * - it has at least one APPROVED root change (409),
 * - every target claim is free (409).
 *
 * One transaction per invoice group, then a re-read and verification. A failed
 * group marks its change FAILED and the remaining groups continue.
 */
export async function applyApprovedChangeSet(input: ApplyChangeSetInput): Promise<ApplyOutcome> {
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
    return { ok: false, code: 'NOT_FOUND', error: 'CHANGE SET NOT FOUND', results: [] }
  }
  if (changeSet.status === 'APPLIED') {
    return { ok: true, code: 'ALREADY_APPLIED', status: 'APPLIED', results: [] }
  }
  if (changeSet.status !== 'APPROVED' && changeSet.status !== 'PARTIALLY_APPROVED') {
    return { ok: false, code: 'NOT_APPROVED', error: 'CHANGE SET IS NOT APPROVED', results: [] }
  }

  const approved = changeSet.changes.filter(
    (change) => change.status === 'APPROVED' && !change.parentChangeId,
  ) as ChangeForApply[]
  if (approved.length === 0) {
    return { ok: false, code: 'NOTHING_APPROVED', error: 'NO APPROVED CHANGES TO APPLY', results: [] }
  }

  const groups = approved.map((change) => ({
    change,
    lockKey: applyLockKeyForChange(change),
  }))
  const lockKeys = [...new Set(groups.map((group) => group.lockKey))]
  const existingClaims = await prisma.automationRecordClaim.findMany({
    where: { venueId: input.venueId, lockKey: { in: lockKeys } },
  })
  const claimByKey = new Map(existingClaims.map((claim) => [claim.lockKey, claim]))
  const conflicts = lockKeys.filter(
    (lockKey) => planClaim(claimByKey.get(lockKey) as ClaimLike | undefined).action === 'BLOCKED',
  )
  if (conflicts.length > 0) {
    return {
      ok: false,
      code: 'RECORD_CLAIMED',
      error: 'RECORD CLAIMED',
      conflicts,
      results: [],
    }
  }

  const results: ApplyChangeResult[] = []
  for (const group of groups) {
    const acquired = await acquireClaim({
      venueId: input.venueId,
      lockKey: group.lockKey,
      change: group.change,
      actorId: input.actorId,
    })
    if (!acquired) {
      results.push({
        changeId: group.change.id,
        targetKind: group.change.targetKind,
        status: 'BLOCKED',
        verified: false,
        error: 'RECORD CLAIMED',
      })
      continue
    }
    try {
      results.push(await applyInvoiceChange({ venueId: input.venueId, change: group.change, actorId: input.actorId }))
    } finally {
      await releaseClaim({
        venueId: input.venueId,
        lockKey: group.lockKey,
        change: group.change,
        actorId: input.actorId,
      })
    }
  }

  const applied = results.filter((result) => result.status === 'APPLIED').length
  const failed = results.filter((result) => result.status === 'FAILED').length
  if (applied === 0 && failed === 0) {
    return { ok: false, code: 'RECORD_CLAIMED', error: 'RECORD CLAIMED', results }
  }

  const status: ChangeSetStatus = failed > 0 ? 'FAILED' : 'APPLIED'
  await prisma.automationChangeSet.update({
    where: { id: changeSet.id },
    data: {
      status,
      appliedAt: status === 'APPLIED' ? new Date() : null,
    },
  })
  await writeAudit(changeSet.id, {
    venueId: input.venueId,
    action: status === 'APPLIED' ? 'CHANGE_SET_APPLIED' : 'CHANGE_SET_APPLY_FAILED',
    actorId: input.actorId,
    after: {
      status,
      applied,
      failed,
      changes: results.map((result) => ({
        changeId: result.changeId,
        status: result.status,
        verified: result.verified,
        ...(result.mismatches ? { mismatches: result.mismatches } : {}),
      })),
    },
  })

  return {
    ok: true,
    code: status === 'FAILED' ? 'PARTIALLY_APPLIED' : 'APPLIED',
    status,
    results,
  }
}
