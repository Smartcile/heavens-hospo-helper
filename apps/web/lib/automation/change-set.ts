// Pure change-set rules for supplier-document automation (#231 Phase A).
// Prisma-free and client-safe: the admin review panel renders the same diff,
// grouping and approval planning the server will enforce in a later phase.

export type ChangeSetStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PARTIALLY_APPROVED'
  | 'REJECTED'
  | 'APPLIED'
  | 'FAILED'

export type ChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'APPLIED' | 'FAILED'

export type TargetKind =
  | 'SUPPLIER_INVOICE'
  | 'DELIVERY'
  | 'INVENTORY_PRICE'
  | 'INVENTORY_STOCK'
  | 'PURCHASE_ORDER'

export type ChangeAction = 'CREATE' | 'UPDATE' | 'ADJUST'

const CHANGE_SET_TRANSITIONS: Record<ChangeSetStatus, ChangeSetStatus[]> = {
  DRAFT: ['PENDING_APPROVAL'],
  PENDING_APPROVAL: ['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'],
  APPROVED: ['APPLIED', 'FAILED'],
  PARTIALLY_APPROVED: ['APPLIED', 'FAILED'],
  REJECTED: [],
  APPLIED: [],
  FAILED: [],
}

const CHANGE_TRANSITIONS: Record<ChangeStatus, ChangeStatus[]> = {
  PENDING: ['APPROVED', 'REJECTED'],
  APPROVED: ['APPLIED', 'REJECTED', 'FAILED'],
  REJECTED: [],
  APPLIED: [],
  FAILED: [],
}

export function canTransitionChangeSet(from: ChangeSetStatus, to: ChangeSetStatus): boolean {
  return CHANGE_SET_TRANSITIONS[from]?.includes(to) ?? false
}

export function canTransitionChange(from: ChangeStatus, to: ChangeStatus): boolean {
  return CHANGE_TRANSITIONS[from]?.includes(to) ?? false
}

export interface StatusLike {
  id: string
  status: ChangeStatus
  parentChangeId?: string | null
  exceptionCode?: string | null
}

/**
 * The status an approval decision leaves the set in. A set with no decisions
 * yet stays PENDING_APPROVAL; all approved = APPROVED; all rejected = REJECTED;
 * a mixture = PARTIALLY_APPROVED.
 */
export function deriveApprovalStatus(changes: readonly Pick<StatusLike, 'status'>[]): ChangeSetStatus {
  if (changes.length === 0) return 'PENDING_APPROVAL'
  let pending = 0
  let approved = 0
  let rejected = 0
  for (const change of changes) {
    if (change.status === 'PENDING') pending += 1
    else if (change.status === 'APPROVED' || change.status === 'APPLIED') approved += 1
    else if (change.status === 'REJECTED') rejected += 1
  }
  if (pending === 0 && rejected === 0 && approved > 0) return 'APPROVED'
  if (pending === 0 && approved === 0 && rejected > 0) return 'REJECTED'
  if (approved === 0) return 'PENDING_APPROVAL'
  return 'PARTIALLY_APPROVED'
}

export interface ChangeSetSummary {
  total: number
  roots: number
  children: number
  pending: number
  approved: number
  rejected: number
  applied: number
  failed: number
  exceptions: number
  approvable: number
}

export function summariseChangeSet(
  changes: readonly (Pick<StatusLike, 'status' | 'parentChangeId' | 'exceptionCode'>)[],
): ChangeSetSummary {
  const summary: ChangeSetSummary = {
    total: changes.length,
    roots: 0,
    children: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    applied: 0,
    failed: 0,
    exceptions: 0,
    approvable: 0,
  }
  for (const change of changes) {
    if (change.parentChangeId) summary.children += 1
    else summary.roots += 1
    if (change.status === 'PENDING') summary.pending += 1
    else if (change.status === 'APPROVED') summary.approved += 1
    else if (change.status === 'REJECTED') summary.rejected += 1
    else if (change.status === 'APPLIED') summary.applied += 1
    else if (change.status === 'FAILED') summary.failed += 1
    if (change.exceptionCode) summary.exceptions += 1
    if (change.status === 'PENDING' && !change.exceptionCode) summary.approvable += 1
  }
  return summary
}

export interface ChangeGroup<T> {
  change: T
  children: T[]
}

/** Groups depth-1 child changes under their parent; unknown parents surface as orphans. */
export function groupChangesForReview<T extends StatusLike & { sortOrder?: number | null }>(
  changes: readonly T[],
): { groups: ChangeGroup<T>[]; orphans: T[] } {
  const byId = new Map(changes.map((change) => [change.id, change]))
  const roots: T[] = []
  const childrenByParent = new Map<string, T[]>()
  const orphans: T[] = []

  for (const change of changes) {
    const parentId = change.parentChangeId
    if (!parentId) {
      roots.push(change)
      continue
    }
    const parent = byId.get(parentId)
    if (!parent || parent.id === change.id) {
      orphans.push(change)
      continue
    }
    const bucket = childrenByParent.get(parentId) ?? []
    bucket.push(change)
    childrenByParent.set(parentId, bucket)
  }

  const byOrder = (a: T, b: T) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id)
  roots.sort(byOrder)
  orphans.sort(byOrder)

  return {
    groups: roots.map((change) => ({
      change,
      children: (childrenByParent.get(change.id) ?? []).sort(byOrder),
    })),
    orphans,
  }
}

export function approvableChangeIds(changes: readonly StatusLike[]): string[] {
  return changes
    .filter((change) => change.status === 'PENDING' && !change.exceptionCode)
    .map((change) => change.id)
}

export interface ApprovalPlan {
  ok: boolean
  errors: string[]
  approved: string[]
  rejected: string[]
  status: ChangeSetStatus
}

/**
 * Plans an approve/reject decision batch.
 *
 * Rules: a change with an exception can never be approved; a child cannot be
 * approved unless its parent is approved in the same batch (or already
 * approved/applied); rejecting a parent rejects its pending/approved children.
 * The caller decides what to do with `ok: false` (Phase D returns 422).
 */
export function planChangeApproval(
  changes: readonly StatusLike[],
  input: { approve?: readonly string[]; reject?: readonly string[] },
): ApprovalPlan {
  const byId = new Map(changes.map((change) => [change.id, change]))
  const errors: string[] = []
  const approveSet = new Set(input.approve ?? [])
  const rejectSet = new Set(input.reject ?? [])
  const blockedApprove = new Set<string>()

  for (const id of approveSet) {
    if (!byId.has(id)) errors.push(`UNKNOWN CHANGE ${id}`)
    if (rejectSet.has(id)) errors.push(`CHANGE ${id} CANNOT BE APPROVED AND REJECTED`)
  }
  for (const id of rejectSet) {
    if (!byId.has(id)) errors.push(`UNKNOWN CHANGE ${id}`)
  }

  for (const id of approveSet) {
    const change = byId.get(id)
    if (!change) continue
    if (change.status !== 'PENDING') {
      errors.push(`CHANGE ${id} IS NOT PENDING`)
      blockedApprove.add(id)
      continue
    }
    if (change.exceptionCode) {
      errors.push(`CHANGE ${id} HAS AN EXCEPTION`)
      blockedApprove.add(id)
      continue
    }
    if (change.parentChangeId) {
      const parent = byId.get(change.parentChangeId)
      const parentApproved =
        approveSet.has(change.parentChangeId) ||
        parent?.status === 'APPROVED' ||
        parent?.status === 'APPLIED'
      if (!parent || !parentApproved) {
        errors.push(`CHANGE ${id} NEEDS ITS PARENT APPROVED FIRST`)
        blockedApprove.add(id)
      }
    }
  }

  for (const id of rejectSet) {
    const change = byId.get(id)
    if (!change) continue
    if (change.status === 'APPLIED' || change.status === 'FAILED' || change.status === 'REJECTED') {
      errors.push(`CHANGE ${id} IS ALREADY SETTLED`)
    }
  }

  // Rejecting a parent rejects its not-yet-settled children too.
  for (const id of [...rejectSet]) {
    for (const candidate of changes) {
      if (candidate.parentChangeId !== id) continue
      if (candidate.status === 'APPLIED' || candidate.status === 'FAILED') continue
      rejectSet.add(candidate.id)
      approveSet.delete(candidate.id)
    }
  }

  const approved: string[] = []
  const rejected: string[] = []
  const projected: ChangeStatus[] = changes.map((change) => {
    if (
      approveSet.has(change.id) &&
      change.status === 'PENDING' &&
      !change.exceptionCode &&
      !blockedApprove.has(change.id)
    ) {
      approved.push(change.id)
      return 'APPROVED'
    }
    if (rejectSet.has(change.id) && (change.status === 'PENDING' || change.status === 'APPROVED')) {
      rejected.push(change.id)
      return 'REJECTED'
    }
    return change.status
  })

  return {
    ok: errors.length === 0,
    errors,
    approved,
    rejected,
    status: deriveApprovalStatus(projected.map((status) => ({ status }))),
  }
}

export interface FieldDiff {
  field: string
  before: unknown
  after: unknown
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => sameValue(value, b[index]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    if (aKeys.length !== bKeys.length) return false
    return aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]))
  }
  return false
}

/**
 * Field-by-field diff of a change's before/after JSON. Nested objects are
 * compared as values (the field list stays top-level so the review table reads
 * like a form). Scalar-only values fall back to a single `value` row.
 */
export function diffChange(before: unknown, after: unknown): FieldDiff[] {
  if (sameValue(before, after)) return []
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...Object.keys(before)]
    for (const key of Object.keys(after)) {
      if (!keys.includes(key)) keys.push(key)
    }
    const diffs: FieldDiff[] = []
    for (const key of keys) {
      if (sameValue(before[key], after[key])) continue
      diffs.push({ field: key, before: before[key], after: after[key] })
    }
    return diffs
  }
  return [{ field: 'value', before, after }]
}

export function formatDiffValue(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

export const TARGET_KIND_LABELS: Record<TargetKind, string> = {
  SUPPLIER_INVOICE: 'INVOICE',
  DELIVERY: 'RECEIVED DATE',
  INVENTORY_PRICE: 'COST PRICE',
  INVENTORY_STOCK: 'STOCK ADJUSTMENT',
  PURCHASE_ORDER: 'PURCHASE ORDER',
}

export function targetKindLabel(kind: string): string {
  return TARGET_KIND_LABELS[kind as TargetKind] ?? kind
}

export function changeActionLabel(action: string): string {
  return action === 'ADJUST' ? 'ADJUST' : action
}
