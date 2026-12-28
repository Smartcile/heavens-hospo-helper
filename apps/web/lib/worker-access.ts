// Worker-app access resolver (#450/#631). Pure and Prisma-free so the worker
// pages, dashboard client and server routes can all share one rule; the DB
// half is `worker-access.server.ts`.
//
// Effective worker access is the assigned Worker Profile at the session venue
// and nothing else:
//   - picking a profile grants exactly the worker screens in that profile (no
//     baseline/intersection, no role-level override);
//   - no assigned profile (or a dead/deleted profile) denies every key;
//   - `Staff.workProfile` (OPERATIONAL vs ADMIN_ONLY) is only a roster
//     visibility flag and never gates worker access;
//   - unknown profile keys are ignored; action keys imply their area's `view`.

import {
  normaliseWorkerPermissionKeys,
  WORKER_PERMISSION_KEYS,
} from '@/lib/worker-permissions/registry'

export interface WorkerProfileAssignment {
  name: string
  permissionKeys: readonly string[]
}

export interface WorkerAccessInput {
  /** The live assigned worker profile, or null when none is assigned. */
  profile?: WorkerProfileAssignment | null
}

export interface WorkerAccess {
  allowedKeys: string[]
  profileName: string | null
  /** Kept for wire compatibility: no assignment never means "default allow". */
  isDefault: boolean
  /** Kept for wire compatibility: there is no role-level override anymore. */
  isAdminOverride: boolean
}

export const EMPTY_WORKER_ACCESS: WorkerAccess = {
  allowedKeys: [],
  profileName: null,
  isDefault: false,
  isAdminOverride: false,
}

export function resolveWorkerAccess(input: WorkerAccessInput): WorkerAccess {
  const profile = input.profile ?? null
  if (!profile) return { ...EMPTY_WORKER_ACCESS }
  return {
    allowedKeys: normaliseWorkerPermissionKeys(profile.permissionKeys),
    profileName: profile.name,
    isDefault: false,
    isAdminOverride: false,
  }
}

export function workerAccessAllows(access: WorkerAccess, key: string): boolean {
  return access.allowedKeys.includes(key)
}

/** Full worker key list (used for seeded "FULL ACCESS" profiles and tests). */
export const ALL_WORKER_PERMISSION_KEYS = WORKER_PERMISSION_KEYS
