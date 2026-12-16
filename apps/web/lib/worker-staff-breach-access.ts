// Worker-side access to the staff CONDUCT breach register. Pure on purpose —
// the worker breach screen is a client component and must not drag the pg
// driver into the browser bundle. The DB half is
// `worker-staff-breach-access.server.ts`.
//
// Not to be confused with `lib/worker-breach-access.ts`, which gates the
// parking / infringement NOTICE queue.
//
// Product decision (triage 2026-11-27): only ADMIN / MANAGER record and review
// conduct breaches. Floor staff get the "my record" view for their OWN rows and
// nothing else, so a `team.staffbreaches.*` grant on a floor STAFF profile is
// deliberately ignored here — the register is manager-only.

export interface WorkerStaffBreachAccess {
  /** May open the breach screen at all (manage the venue, or has own rows). */
  allowed: boolean
  /** Whole-venue register (record, filter by person, resolve). */
  canViewAll: boolean
  /** Record a breach against another person. */
  canCreate: boolean
  /** RESOLVE / REOPEN a breach from the phone (delete is admin-only). */
  canResolve: boolean
  /** At least one live breach names this person — drives the floor tile. */
  hasOwnRecord: boolean
}

export const EMPTY_WORKER_STAFF_BREACH_ACCESS: WorkerStaffBreachAccess = {
  allowed: false,
  canViewAll: false,
  canCreate: false,
  canResolve: false,
  hasOwnRecord: false,
}

export interface WorkerStaffBreachAccessInput {
  role: string | null | undefined
  /** `Staff.restricted` — only meaningful for MANAGER. */
  restricted: boolean
  /** This person's grants at the session venue. */
  grants: readonly string[]
  hasOwnRecord: boolean
}

/**
 * Resolve the phone capabilities. Mirrors `resolveAccess`: ADMIN bypasses,
 * an unrestricted MANAGER keeps legacy full access, a restricted MANAGER needs
 * the explicit grants, and floor STAFF never manage the register.
 */
export function resolveWorkerStaffBreachAccess(
  input: WorkerStaffBreachAccessInput,
): WorkerStaffBreachAccess {
  const { role, restricted, grants, hasOwnRecord } = input

  if (role === 'ADMIN') {
    return { allowed: true, canViewAll: true, canCreate: true, canResolve: true, hasOwnRecord }
  }

  if (role === 'MANAGER') {
    if (!restricted) {
      return { allowed: true, canViewAll: true, canCreate: true, canResolve: true, hasOwnRecord }
    }
    const set = new Set(grants)
    const canViewAll = set.has('team.staffbreaches.view')
    return {
      allowed: canViewAll || hasOwnRecord,
      canViewAll,
      canCreate: set.has('team.staffbreaches.create'),
      canResolve: set.has('team.staffbreaches.resolve'),
      hasOwnRecord,
    }
  }

  // Floor staff: own record only.
  return {
    allowed: hasOwnRecord,
    canViewAll: false,
    canCreate: false,
    canResolve: false,
    hasOwnRecord,
  }
}
