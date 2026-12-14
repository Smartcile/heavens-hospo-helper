// Pure audit helpers for supplier-document automation (#231 Phase A).
// Append-only: the database row has no updatedAt/deletedAt, and the server
// never writes a credential or session value into an audit payload.

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  JOB_CREATED: 'JOB CREATED',
  JOB_UPDATED: 'JOB UPDATED',
  CHANGE_SET_CREATED: 'CHANGE SET CREATED',
  CHANGE_SET_SUBMITTED: 'CHANGE SET SUBMITTED',
  CHANGE_APPROVED: 'CHANGE APPROVED',
  CHANGE_REJECTED: 'CHANGE REJECTED',
  CHANGE_SET_APPROVED: 'CHANGE SET APPROVED',
  CHANGE_SET_PARTIALLY_APPROVED: 'CHANGE SET PARTIALLY APPROVED',
  CHANGE_SET_PARTIALLY_REVIEWED: 'CHANGE SET PARTIALLY REVIEWED',
  CHANGE_SET_REJECTED: 'CHANGE SET REJECTED',
  CHANGE_SET_APPLIED: 'CHANGE SET APPLIED',
  CHANGE_SET_APPLY_FAILED: 'CHANGE SET APPLY FAILED',
  CHANGE_APPLIED: 'CHANGE APPLIED',
  CHANGE_FAILED: 'CHANGE FAILED',
  CHANGE_VERIFY_FAILED: 'VERIFY FAILED',
  RECORD_CLAIMED: 'RECORD CLAIMED',
  RECORD_RELEASED: 'RECORD RELEASED',
  RECORD_RECLAIMED: 'RECORD RECLAIMED',
}

export function describeAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? String(action ?? '').replace(/_/g, ' ')
}

export interface AuditEventLike {
  id: string
  action: string
  createdAt: string | Date
}

/** Newest first; equal timestamps keep their incoming order (stable sort). */
export function sortAuditNewestFirst<T extends AuditEventLike>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => {
    const left = new Date(a.createdAt).getTime()
    const right = new Date(b.createdAt).getTime()
    return right - left
  })
}

const SENSITIVE_KEY =
  /(pass(word)?|secret|token|cookie|authori[sz]ation|credential|session|api[-_]?key)/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Recursively replaces values under sensitive-looking keys with [REDACTED].
 * Used before an audit row is written, so a stray `{ password }` payload can
 * never leak into the audit feed or the admin UI.
 */
export function redactSensitiveValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactSensitiveValues(entry))
  if (!isPlainObject(value)) return value
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactSensitiveValues(entry)
  }
  return result
}

export interface AutomationAuditInput {
  venueId: string
  action: string
  actorId?: string | null
  jobId?: string | null
  runId?: string | null
  changeSetId?: string | null
  changeId?: string | null
  field?: string | null
  before?: unknown
  after?: unknown
  note?: string | null
}

/**
 * Builds the Prisma create payload for an audit row. Optional ids are omitted
 * (not stored as null) and JSON payloads are redacted first.
 */
export function auditEventData(input: AutomationAuditInput): Record<string, unknown> {
  const data: Record<string, unknown> = {
    venueId: input.venueId,
    action: input.action,
  }
  if (input.actorId) data.actorId = input.actorId
  if (input.jobId) data.jobId = input.jobId
  if (input.runId) data.runId = input.runId
  if (input.changeSetId) data.changeSetId = input.changeSetId
  if (input.changeId) data.changeId = input.changeId
  if (input.field) data.field = input.field
  if (input.before !== undefined) data.beforeJson = redactSensitiveValues(input.before)
  if (input.after !== undefined) data.afterJson = redactSensitiveValues(input.after)
  if (input.note) data.note = input.note
  return data
}
