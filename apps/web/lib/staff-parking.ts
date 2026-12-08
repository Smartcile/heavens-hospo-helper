// Pure rules for staff number plates. Prisma-free so the worker card and the
// admin panel share exactly the same validation.
//
// One area per plate (#240 PR 2): a plate row belongs to exactly one
// StaffParkingArea. Duplicate/owner checks stay VENUE-WIDE (the area is display
// only); the "first plate needs no reason" rule is per target area.

import { isValidPlate, normalisePlate } from './parking'

export const PLATE_REASON_MAX = 500
export const STAFF_AREA_NAME_MAX = 60

export type StaffParkingPlateStatus = 'ACTIVE' | 'RETIRED'
export type StaffParkingRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export interface ExistingPlate {
  id: string
  plate: string
  status: string
  staffParkingAreaId?: string | null
  areaName?: string | null
}

export interface PendingPlate {
  plate: string
  staffParkingAreaId?: string | null
  areaName?: string | null
}

export interface PlateOwner {
  staffId: string
  plate: string
}

export interface PlateMoveTarget {
  id: string
  venueId: string
  isActive: boolean
  deletedAt: Date | string | null
}

/** The first plate in the target area needs no explanation; an add/change does. */
export function requiresChangeReason(activePlateCount: number): boolean {
  return activePlateCount > 0
}

/** Rows that belong to one area (used for the per-area reason rule). */
export function platesInArea<T extends { staffParkingAreaId?: string | null }>(
  rows: T[],
  areaId: string,
): T[] {
  return rows.filter((row) => row.staffParkingAreaId === areaId)
}

function areaSuffix(row: { areaName?: string | null }): string {
  const name = (row.areaName ?? '').trim()
  return name ? ` IN ${name}` : ''
}

export function plateSubmissionError(input: {
  plate: string
  reason?: string | null
  activePlates: ExistingPlate[]
  pendingPlates?: PendingPlate[]
  otherOwners?: PlateOwner[]
  staffId: string
  /** The area the new plate/change belongs to. */
  staffParkingAreaId: string
}): string | null {
  const plate = normalisePlate(input.plate)
  if (!isValidPlate(plate)) return 'NUMBER PLATE MUST BE 1–6 LETTERS OR DIGITS'

  // Venue-wide: the same plate cannot be ACTIVE or PENDING for this person in
  // ANY area, and cannot be ACTIVE for another person. The error names the
  // area it already belongs to.
  const duplicateActive = input.activePlates.find(
    (row) => row.status === 'ACTIVE' && normalisePlate(row.plate) === plate,
  )
  if (duplicateActive) {
    return `THAT PLATE IS ALREADY ON YOUR LIST${areaSuffix(duplicateActive)}`
  }

  const duplicatePending = (input.pendingPlates ?? []).find(
    (row) => normalisePlate(row.plate) === plate,
  )
  if (duplicatePending) {
    return `THIS PLATE IS ALREADY WAITING FOR APPROVAL${areaSuffix(duplicatePending)}`
  }

  const owned = (input.otherOwners ?? []).some(
    (row) => row.staffId !== input.staffId && normalisePlate(row.plate) === plate,
  )
  if (owned) return 'THAT PLATE IS ALREADY REGISTERED TO ANOTHER STAFF MEMBER'

  const activeInTargetArea = platesInArea(
    input.activePlates.filter((row) => row.status === 'ACTIVE'),
    input.staffParkingAreaId,
  )
  const reason = (input.reason ?? '').trim()
  if (requiresChangeReason(activeInTargetArea.length) && !reason) {
    return 'ADD A NOTE TO EXPLAIN THIS CHANGE'
  }
  if (reason.length > PLATE_REASON_MAX) {
    return `NOTE MUST BE ${PLATE_REASON_MAX} CHARACTERS OR LESS`
  }

  return null
}

/** Validation for an explicit manager MOVE. Same area / inactive / duplicate. */
export function plateMoveError(input: {
  plateVenueId: string
  currentAreaId: string | null
  targetAreaId: string
  targetArea: PlateMoveTarget | null
  /** The same plate is already ACTIVE (plate) or PENDING (request) there. */
  duplicateInTarget: boolean
}): { status: 404 | 409 | 422; error: string } | null {
  const target = input.targetArea
  if (!target || target.deletedAt || target.venueId !== input.plateVenueId) {
    return { status: 404, error: 'PARKING AREA NOT FOUND' }
  }
  if (!target.isActive) {
    return { status: 422, error: 'PARKING AREA IS NOT ACTIVE' }
  }
  if (input.currentAreaId === input.targetAreaId) {
    return { status: 422, error: 'THIS PLATE IS ALREADY IN THAT AREA' }
  }
  if (input.duplicateInTarget) {
    return {
      status: 409,
      error: 'THAT PLATE IS ALREADY ACTIVE OR PENDING IN THAT AREA',
    }
  }
  return null
}

export function normaliseStaffAreaName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').toUpperCase() : ''
}

export function staffAreaNameError(raw: unknown): string | null {
  const name = normaliseStaffAreaName(raw)
  if (!name) return 'GIVE THE PARKING AREA A NAME'
  if (name.length > STAFF_AREA_NAME_MAX) {
    return `AREA NAME MUST BE ${STAFF_AREA_NAME_MAX} CHARACTERS OR LESS`
  }
  return null
}

export const STAFF_AREA_NOTES_MAX = 500

export interface StaffAreaInput {
  name: string
  notes: string | null
  isActive: boolean
  sortOrder: number
}

export type NormaliseStaffAreaResult =
  | { ok: true; value: StaffAreaInput }
  | { ok: false; error: string }

export function normaliseStaffAreaInput(body: Record<string, unknown>): NormaliseStaffAreaResult {
  const nameError = staffAreaNameError(body.name)
  if (nameError) return { ok: false, error: nameError }

  const notes = typeof body.notes === 'string' ? body.notes.trim() : ''
  if (notes.length > STAFF_AREA_NOTES_MAX) {
    return { ok: false, error: `NOTES MUST BE ${STAFF_AREA_NOTES_MAX} CHARACTERS OR LESS` }
  }

  const rawSort = Number(body.sortOrder)
  return {
    ok: true,
    value: {
      name: normaliseStaffAreaName(body.name),
      notes: notes || null,
      isActive: body.isActive !== false,
      sortOrder: Number.isFinite(rawSort) ? Math.round(rawSort) : 0,
    },
  }
}

export function validateReviewAction(value: unknown): 'APPROVE' | 'REJECT' | null {
  const action = String(value ?? '').toUpperCase()
  return action === 'APPROVE' || action === 'REJECT' ? action : null
}

export function reviewTransitionError(status: string): string | null {
  return status === 'PENDING' ? null : 'THIS REQUEST HAS ALREADY BEEN REVIEWED'
}

export function requestKind(previousPlate: string | null | undefined): 'ADD' | 'CHANGE' {
  return previousPlate ? 'CHANGE' : 'ADD'
}

export function describeRequestStatus(status: string): string {
  if (status === 'APPROVED') return 'APPROVED'
  if (status === 'REJECTED') return 'REJECTED'
  return 'WAITING FOR APPROVAL'
}

export function describePlateStatus(status: string): string {
  return status === 'RETIRED' ? 'RETIRED' : 'ACTIVE'
}

/** Pending first, then newest first. */
export function sortStaffPlateRequests<
  T extends { status: string; createdAt: string | Date },
>(rows: T[]): T[] {
  const rank = (status: string) => (status === 'PENDING' ? 0 : 1)
  return [...rows].sort((a, b) => {
    const byStatus = rank(a.status) - rank(b.status)
    if (byStatus !== 0) return byStatus
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
}

export function nextPlateFromApproval(input: {
  existing: ExistingPlate[]
  plate: string
  previousPlate?: string | null
}): { retireIds: string[]; plate: string } {
  const plate = normalisePlate(input.plate)
  const previous = input.previousPlate ? normalisePlate(input.previousPlate) : null
  const retireIds = previous
    ? input.existing
        .filter(
          (row) => row.status === 'ACTIVE' && normalisePlate(row.plate) === previous,
        )
        .map((row) => row.id)
    : []
  return { retireIds, plate }
}
