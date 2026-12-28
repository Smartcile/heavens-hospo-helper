// Worker-side access to the staff CONDUCT breach register (#631). Pure on
// purpose — the worker breach screen is a client component and must not drag
// the pg driver into the browser bundle. The DB half is
// `worker-staff-breach-access.server.ts`.
//
// Profile-only: `worker.breaches.view` opens the register (or the person's own
// record), `worker.breaches.create` records a breach, and
// `worker.breaches.resolve` resolves/reopens one.

export interface WorkerStaffBreachAccess {
  /** May open the breach screen at all (manage the venue, or has own rows). */
  allowed: boolean
  /** Whole-venue register (record, filter by person, resolve). */
  canViewAll: boolean
  /** Record a breach against another person. */
  canCreate: boolean
  /** RESOLVE / REOPEN a breach from the phone. */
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

export function resolveWorkerStaffBreachAccessFromKeys(
  allowedKeys: readonly string[],
  hasOwnRecord: boolean,
): WorkerStaffBreachAccess {
  const set = new Set(allowedKeys)
  const canViewAll = set.has('worker.breaches.view')
  return {
    allowed: canViewAll || hasOwnRecord,
    canViewAll,
    canCreate: canViewAll && set.has('worker.breaches.create'),
    canResolve: canViewAll && set.has('worker.breaches.resolve'),
    hasOwnRecord,
  }
}
