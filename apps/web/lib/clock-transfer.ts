// Pure clock-transfer rules + audit builder (#542). Prisma-free and client-safe.
//
// A completed clock session may move between linked venues without changing
// the staff member, times, breaks, notes or SwiftPOS vendor identity. The
// destination is re-resolved to its own rostered role and the previous
// approval is reset to PENDING (destination manager re-approves). Every change
// is written as existing `TimeClockEdit` audit rows in the same transaction.

import { localTimeParts } from '@/lib/weather'
import { isAdminOnlyWorkProfile } from '@/lib/staff-profile'

/** Maximum stored length of the optional transfer reason audit value. */
export const CLOCK_TRANSFER_REASON_MAX_LENGTH = 500

export type ClockTransferBlockCode =
  | 'SESSION_NOT_COMPLETED'
  | 'STAFF_DELETED'
  | 'STAFF_NOT_OPERATIONAL'
  | 'DESTINATION_SAME_AS_SOURCE'
  | 'DESTINATION_NOT_LIVE'
  | 'DESTINATION_NOT_LINKED'
  | 'SWIFTPOS_CROSS_FAMILY'
  | 'STAFF_NO_DESTINATION_ACCESS'
  | 'DUPLICATE_CLOCK'
  | 'PAY_PERIOD_CLOSED'

export interface ClockTransferBlocker {
  code: ClockTransferBlockCode
  message: string
}

export interface ClockTransferEvaluationInput {
  clock: {
    venueId: string
    isActive: boolean
    clockOut: Date | string | null
    source: string
    swiftPosClockId?: string | null
    approvalStatus: string
    positionId?: string | null
  }
  staff: {
    deletedAt?: Date | string | null
    workProfile?: string | null
    /** Inactive-but-not-deleted staff remain transferable. */
    isActive?: boolean | null
    /** Live staff access at the destination (home venue or live shared link). */
    hasDestinationAccess: boolean
  }
  toVenueId: string
  destination: {
    id: string
    name?: string | null
    isActive?: boolean | null
    deletedAt?: Date | string | null
  } | null
  sourceVenueName?: string | null
  /** Destination is in the same live shared SwiftPOS family as the source. */
  sameSwiftPosFamily: boolean
  /** Destination forms a live staff-sharing pair with the source for this staff. */
  staffSharePair: boolean
  duplicateAtDestination: boolean
  closedPeriod: { source: boolean; destination: boolean }
}

export interface ClockTransferEvaluation {
  blockers: ClockTransferBlocker[]
  linkedDestination: boolean
  approvalReset: boolean
}

function venueLabel(name: string | null | undefined, fallback: string): string {
  return (name?.trim() || fallback).toUpperCase()
}

/** True when a session has moved beyond the approval workflow and must be re-approved. */
export function shouldResetApproval(status: string): boolean {
  return status === 'APPROVED' || status === 'REJECTED'
}

/**
 * The staff-sharing pair rule: one venue is the staff member's home venue and
 * the other has a live StaffVenue link (whose home venue still shares STAFF for
 * operational staff, or the link itself for ADMIN_ONLY access). Other sharing
 * scopes never count.
 */
export function staffShareLinkedVenueIds(args: {
  homeVenueId: string
  sharedVenueIds: readonly string[]
  sourceVenueId: string
}): string[] {
  const shared = [
    ...new Set(
      args.sharedVenueIds.filter(
        (id) => typeof id === 'string' && id.trim() !== '' && id !== args.homeVenueId,
      ),
    ),
  ]
  if (args.homeVenueId === args.sourceVenueId) return shared
  return shared.includes(args.sourceVenueId) ? [args.homeVenueId] : []
}

export function isLiveStaffSharePair(args: {
  homeVenueId: string
  sharedVenueIds: readonly string[]
  sourceVenueId: string
  destinationVenueId: string
}): boolean {
  if (!args.destinationVenueId || args.destinationVenueId === args.sourceVenueId) return false
  return staffShareLinkedVenueIds(args).includes(args.destinationVenueId)
}

/** Evaluate all transfer eligibility rules and return every blocker found. */
export function evaluateClockTransfer(input: ClockTransferEvaluationInput): ClockTransferEvaluation {
  const blockers: ClockTransferBlocker[] = []
  const sourceName = venueLabel(input.sourceVenueName, input.clock.venueId)
  const destinationName = venueLabel(
    input.destination?.name ?? input.destination?.id,
    input.toVenueId,
  )

  if (input.clock.isActive || !input.clock.clockOut) {
    blockers.push({
      code: 'SESSION_NOT_COMPLETED',
      message: 'ONLY COMPLETED CLOCKS CAN BE TRANSFERRED — CLOCK OUT FIRST',
    })
  }
  if (input.staff.deletedAt) {
    blockers.push({
      code: 'STAFF_DELETED',
      message: 'THIS STAFF MEMBER IS DELETED — THEIR CLOCKS CANNOT BE TRANSFERRED',
    })
  }
  if (isAdminOnlyWorkProfile(input.staff.workProfile)) {
    blockers.push({
      code: 'STAFF_NOT_OPERATIONAL',
      message: 'ADMIN ACCESS ONLY PROFILES ARE NOT ROSTERED — THIS CLOCK CANNOT BE TRANSFERRED',
    })
  }
  if (!input.toVenueId || input.toVenueId === input.clock.venueId) {
    blockers.push({
      code: 'DESTINATION_SAME_AS_SOURCE',
      message: 'CHOOSE A DIFFERENT VENUE TO TRANSFER TO',
    })
  }
  if (
    !input.destination ||
    input.destination.deletedAt != null ||
    input.destination.isActive === false
  ) {
    blockers.push({
      code: 'DESTINATION_NOT_LIVE',
      message: 'TRANSFER VENUE IS UNKNOWN OR INACTIVE',
    })
  }

  const linkedDestination = input.sameSwiftPosFamily || input.staffSharePair
  if (!linkedDestination) {
    blockers.push({
      code: 'DESTINATION_NOT_LINKED',
      message: `${destinationName} IS NOT LINKED TO ${sourceName} — ONLY LINKED VENUES CAN RECEIVE CLOCKS`,
    })
  }
  if (input.clock.source === 'SWIFTPOS' && !input.sameSwiftPosFamily) {
    blockers.push({
      code: 'SWIFTPOS_CROSS_FAMILY',
      message:
        'SWIFTPOS CLOCKS CAN ONLY MOVE WITHIN THE SAME SHARED SWIFTPOS FAMILY — ANOTHER VENUE WOULD RE-IMPORT THE CLOCK',
    })
  }
  if (!input.staff.hasDestinationAccess) {
    blockers.push({
      code: 'STAFF_NO_DESTINATION_ACCESS',
      message:
        'THIS STAFF MEMBER DOES NOT HAVE LIVE ACCESS AT THE DESTINATION VENUE — PAYROLL WOULD DROP THE SESSION',
    })
  }
  if (input.duplicateAtDestination) {
    blockers.push({
      code: 'DUPLICATE_CLOCK',
      message: `CLOCK ALREADY EXISTS AT ${destinationName}`,
    })
  }
  if (input.closedPeriod.source) {
    blockers.push({
      code: 'PAY_PERIOD_CLOSED',
      message: `PAY PERIOD IS CLOSED AT ${sourceName} — THIS CLOCK CANNOT BE TRANSFERRED`,
    })
  }
  if (input.closedPeriod.destination) {
    blockers.push({
      code: 'PAY_PERIOD_CLOSED',
      message: `PAY PERIOD IS CLOSED AT ${destinationName} — THIS CLOCK CANNOT BE TRANSFERRED`,
    })
  }

  return {
    blockers,
    linkedDestination,
    approvalReset: shouldResetApproval(input.clock.approvalStatus),
  }
}

export interface ClockTransferAuditRow {
  field: string
  oldValue: string | null
  newValue: string | null
}

export interface ClockTransferUpdateData {
  venueId: string
  positionId: string | null
  approvalStatus?: 'PENDING'
  approvedById?: null
  approvedAt?: null
  rejectedReason?: null
}

export interface ClockTransferWritesInput {
  clock: {
    venueId: string
    positionId: string | null
    approvalStatus: string
  }
  toVenueId: string
  nextPositionId: string | null
  reason?: string | null
}

export interface ClockTransferWrites {
  update: ClockTransferUpdateData
  audit: ClockTransferAuditRow[]
  approvalReset: boolean
  positionChanged: boolean
}

/**
 * Build the narrow in-place update + `TimeClockEdit` audit rows. Fields not
 * listed here (staff, times, breaks, note, source, vendor identity, SwiftPOS
 * location snapshot) are deliberately never touched.
 */
export function buildClockTransferWrites(input: ClockTransferWritesInput): ClockTransferWrites {
  const approvalReset = shouldResetApproval(input.clock.approvalStatus)
  const update: ClockTransferUpdateData = {
    venueId: input.toVenueId,
    positionId: input.nextPositionId,
  }
  const audit: ClockTransferAuditRow[] = [
    { field: 'venueId', oldValue: input.clock.venueId, newValue: input.toVenueId },
  ]

  const positionChanged = (input.clock.positionId ?? null) !== (input.nextPositionId ?? null)
  if (positionChanged) {
    audit.push({
      field: 'positionId',
      oldValue: input.clock.positionId ?? '',
      newValue: input.nextPositionId ?? '',
    })
  }
  if (approvalReset) {
    update.approvalStatus = 'PENDING'
    update.approvedById = null
    update.approvedAt = null
    update.rejectedReason = null
    audit.push({
      field: 'approvalStatus',
      oldValue: input.clock.approvalStatus,
      newValue: 'PENDING',
    })
  }
  const reason =
    typeof input.reason === 'string'
      ? input.reason.trim().slice(0, CLOCK_TRANSFER_REASON_MAX_LENGTH)
      : ''
  if (reason) {
    audit.push({ field: 'venueTransferReason', oldValue: null, newValue: reason })
  }

  return { update, audit, approvalReset, positionChanged }
}

/** The session's venue-local calendar day as `YYYY-MM-DD` (for closed-period checks). */
export function clockSessionDateKey(
  clockIn: Date | string,
  timezone: string | null | undefined,
): string {
  const at = clockIn instanceof Date ? clockIn : new Date(clockIn)
  if (Number.isNaN(at.getTime())) return ''
  return localTimeParts(at, timezone?.trim() || 'Pacific/Auckland').dateKey
}

// ── Clock edit helpers (#580) ──────────────────────────────────────────

export interface ClockPositionAvailability {
  venueId?: string | null
  isActive?: boolean | null
  deletedAt?: Date | string | null
}

/**
 * A position is selectable for a clock at `venueId` when it exists, is not
 * soft-deleted, is active and belongs to that venue. Never trust the client.
 */
export function isClockPositionAvailableAtVenue(
  position: ClockPositionAvailability | null | undefined,
  venueId: string | null | undefined,
): boolean {
  if (!position || !venueId) return false
  return (
    position.venueId === venueId &&
    position.deletedAt == null &&
    position.isActive !== false
  )
}

export interface ClockEditAuditRow {
  field: string
  oldValue: string
  newValue: string
}

export interface ClockPositionEdit {
  positionId: string | null
  changed: boolean
  audit: ClockEditAuditRow | null
}

/**
 * Build the position update + `TimeClockEdit` audit row for an edited clock.
 * Unchanged selections write nothing and emit no audit row.
 */
export function buildClockPositionEdit(args: {
  currentPositionId: string | null
  nextPositionId: string | null
}): ClockPositionEdit {
  const current = args.currentPositionId ?? null
  const next = args.nextPositionId ?? null
  if (current === next) return { positionId: current, changed: false, audit: null }
  return {
    positionId: next,
    changed: true,
    audit: { field: 'positionId', oldValue: current ?? '', newValue: next ?? '' },
  }
}
