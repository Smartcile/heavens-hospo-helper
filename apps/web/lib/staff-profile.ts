// Staff work profile (#421) — pure, Prisma-free, client-safe.
//
// `OPERATIONAL` (the default for every existing staff member) is floor staff:
// they appear in roster, availability, clocks, payroll, training, tasks, tips,
// events and the worker app. `ADMIN_ONLY` is a management / administration
// profile that uses the admin panel (and permission grants) but is excluded
// from every operational surface and cannot use the worker app.
//
// Use `operationalStaffWhere()` in every ELIGIBILITY / SELECTION query. Keep
// historical attribution / name lookups unfiltered so a person switched to
// ADMIN_ONLY later still renders.

export type StaffWorkProfile = 'OPERATIONAL' | 'ADMIN_ONLY'

export const STAFF_WORK_PROFILES: readonly StaffWorkProfile[] = ['OPERATIONAL', 'ADMIN_ONLY']

export const WORK_PROFILE_LABELS: Record<StaffWorkProfile, string> = {
  OPERATIONAL: 'OPERATIONAL',
  ADMIN_ONLY: 'ADMIN ACCESS ONLY — NOT ROSTERED',
}

export const WORK_PROFILE_SHORT_LABELS: Record<StaffWorkProfile, string> = {
  OPERATIONAL: 'OPERATIONAL',
  ADMIN_ONLY: 'ADMIN ACCESS',
}

/** Coerce an unknown/old value to a work profile. Missing = OPERATIONAL. */
export function normaliseWorkProfile(value: unknown): StaffWorkProfile {
  return value === 'ADMIN_ONLY' ? 'ADMIN_ONLY' : 'OPERATIONAL'
}

/** True when the person is part of the operational floor (missing = OPERATIONAL). */
export function isOperationalWorkProfile(profile: unknown): boolean {
  return normaliseWorkProfile(profile) === 'OPERATIONAL'
}

/** True when the person is admin-access only (not rostered). */
export function isAdminOnlyWorkProfile(profile: unknown): boolean {
  return normaliseWorkProfile(profile) === 'ADMIN_ONLY'
}

/**
 * Prisma where-fragment for operational staff. Returns a structural literal
 * (no Prisma import) so every query can spread it: `...operationalStaffWhere()`.
 */
export function operationalStaffWhere(): { workProfile: 'OPERATIONAL' } {
  return { workProfile: 'OPERATIONAL' }
}

/** Long label for the selector / badge title. */
export function describeWorkProfile(profile: unknown): string {
  return WORK_PROFILE_LABELS[normaliseWorkProfile(profile)]
}

/** Short badge label for tables. */
export function workProfileBadgeLabel(profile: unknown): string {
  return WORK_PROFILE_SHORT_LABELS[normaliseWorkProfile(profile)]
}

export interface StaffProfileChangeInput {
  /** Effective role after the save (undefined = current role). */
  role?: string | null
  /** Requested work profile (undefined = leave unchanged / default). */
  workProfile?: unknown
}

export type StaffProfileValidation =
  | { ok: true; workProfile: StaffWorkProfile }
  | { ok: false; error: string }

/**
 * Validate a role + work-profile pairing. `ADMIN_ONLY` requires role ADMIN or
 * MANAGER — floor STAFF never reach the admin panel and the worker app is
 * blocked for ADMIN_ONLY, so that pairing would be a dead account. An unknown
 * workProfile value is rejected when explicitly supplied.
 */
export function validateStaffProfileChange(input: StaffProfileChangeInput): StaffProfileValidation {
  if (input.workProfile !== undefined && input.workProfile !== null && input.workProfile !== '') {
    if (input.workProfile !== 'OPERATIONAL' && input.workProfile !== 'ADMIN_ONLY') {
      return { ok: false, error: 'UNKNOWN WORK PROFILE' }
    }
  }
  const profile = normaliseWorkProfile(input.workProfile)
  if (profile === 'ADMIN_ONLY') {
    const role = input.role
    if (role !== 'ADMIN' && role !== 'MANAGER') {
      return {
        ok: false,
        error: 'ADMIN ACCESS ONLY REQUIRES AN ADMIN OR MANAGER ROLE',
      }
    }
  }
  return { ok: true, workProfile: profile }
}
