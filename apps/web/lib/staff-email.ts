/**
 * Staff email-clash helpers (#454).
 *
 * `Staff.email` is a GLOBAL unique login that also covers soft-deleted rows
 * (`deletedAt` is not part of the index). The create and edit routes share
 * these 409 bodies so the contract cannot drift.
 *
 * A live clash can carry `existingStaff` metadata, but only when the route
 * passes `includeExisting` (ADMIN-only): a manager must never learn the
 * name/venue of a person outside their scope. Soft-deleted rows stay blocked
 * and are never auto-revived.
 */

export interface StaffEmailClashRow {
  id: string
  firstName: string
  lastName: string
  venueId: string
  deletedAt: Date | null
  venue?: { id: string; name: string } | null
}

export interface StaffEmailClashExisting {
  id: string
  name: string
  venueId: string
  venueName: string | null
}

export interface StaffEmailClashBody {
  error: string
  code: 'EMAIL_TAKEN' | 'EMAIL_TAKEN_DELETED'
  existingStaff?: StaffEmailClashExisting
}

export const STAFF_EMAIL_TAKEN_MESSAGE =
  'That email belongs to an existing staff member — add the other venue under SHARED VENUES instead of creating a second account'

export const STAFF_EMAIL_DELETED_MESSAGE =
  'That email belongs to a deleted staff member — free that email or restore the record first'

/**
 * Build the 409 body for an email clash. Pass `row: null` for a P2002 race
 * (or a legacy row the lower-cased pre-check could not find).
 */
export function staffEmailClashBody(
  row: StaffEmailClashRow | null,
  options: { includeExisting: boolean },
): StaffEmailClashBody {
  if (row?.deletedAt) {
    return { error: STAFF_EMAIL_DELETED_MESSAGE, code: 'EMAIL_TAKEN_DELETED' }
  }
  const body: StaffEmailClashBody = {
    error: STAFF_EMAIL_TAKEN_MESSAGE,
    code: 'EMAIL_TAKEN',
  }
  if (row && options.includeExisting) {
    body.existingStaff = {
      id: row.id,
      name: `${row.firstName} ${row.lastName}`.trim(),
      venueId: row.venueId,
      venueName: row.venue?.name ?? null,
    }
  }
  return body
}

/**
 * Structural unique-constraint check — the Prisma 7 PG driver adapter does not
 * always shape `meta.target` the same way, so rely on `code` only.
 */
export function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  )
}
