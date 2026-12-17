// Worker-app access resolver (#450). Pure and Prisma-free so the worker pages,
// dashboard client and server routes can all share one rule; the DB half is
// `worker-access.server.ts`.
//
// Effective worker access:
//   - ADMIN and an unrestricted MANAGER always get every worker function
//     (literal admin override — profiles never hide the worker app from them).
//   - A restricted MANAGER's worker access = the existing role/grant baseline
//     AND the assigned worker profile (when one is assigned).
//   - Floor STAFF = existing baseline (tips and the training-status board stay
//     manager-only; profiles cannot grant them) AND the assigned profile.
//   - No assigned profile row = legacy default: the baseline is unchanged, so
//     existing venues and workers behave exactly as today.
//   - ADMIN_ONLY work profiles are admin-panel only and get no worker keys.
//   - Unknown profile keys are ignored; action keys imply their area's `view`.

import {
  allWorkerPermissionKeys,
  normaliseWorkerPermissionKeys,
  WORKER_PERMISSION_KEYS,
} from '@/lib/worker-permissions/registry'

export interface WorkerProfileAssignment {
  name: string
  permissionKeys: readonly string[]
}

export interface WorkerAccessInput {
  role: string | null | undefined
  /** Staff.restricted / effective restricted state for a MANAGER. */
  restricted: boolean
  /** Staff.workProfile — ADMIN_ONLY gets no worker access. */
  workProfile?: string | null
  /** Existing admin grants at the venue (used for restricted-manager tips). */
  grants?: readonly string[]
  /** The live assigned worker profile, or null when none is assigned. */
  profile?: WorkerProfileAssignment | null
}

export interface WorkerAccess {
  allowedKeys: string[]
  profileName: string | null
  isDefault: boolean
  isAdminOverride: boolean
}

export const EMPTY_WORKER_ACCESS: WorkerAccess = {
  allowedKeys: [],
  profileName: null,
  isDefault: false,
  isAdminOverride: false,
}

const TIPS_KEYS = ['worker.tips.view', 'worker.tips.approve', 'worker.tips.issue']
const MANAGER_ONLY_STAFF_KEYS = [
  ...TIPS_KEYS,
  'worker.training-status.view',
  'worker.team.view',
]

/**
 * The legacy (no-profile) worker baseline for a role + effective grants.
 * This encodes only capabilities that already exist today:
 *  - every operational worker can open all worker screens except tips /
 *    training-status;
 *  - a restricted manager only gets the tips keys their grants allow (the
 *    existing `workerTipsAccess` rule);
 *  - floor STAFF never get tips or the training-status board.
 * Everything else stays governed by the existing helper libraries and the
 * profile layer can only narrow this set.
 */
export function baselineWorkerKeys(input: {
  role: string | null | undefined
  restricted: boolean
  grants?: readonly string[]
}): string[] {
  const role = input.role ?? ''
  if (role === 'ADMIN') return [...WORKER_PERMISSION_KEYS]

  if (role === 'MANAGER') {
    if (!input.restricted) return [...WORKER_PERMISSION_KEYS]
    const grants = new Set(input.grants ?? [])
    const allowed = new Set(WORKER_PERMISSION_KEYS)
    const tipsView = grants.has('performance.tips.view')
    if (!tipsView) {
      for (const key of TIPS_KEYS) allowed.delete(key)
    } else {
      if (!grants.has('performance.tips.approve')) allowed.delete('worker.tips.approve')
      if (!grants.has('performance.tips.issue')) allowed.delete('worker.tips.issue')
    }
    return WORKER_PERMISSION_KEYS.filter((key) => allowed.has(key))
  }

  if (role === 'STAFF') {
    const blocked = new Set(MANAGER_ONLY_STAFF_KEYS)
    return WORKER_PERMISSION_KEYS.filter((key) => !blocked.has(key))
  }

  return []
}

function denyAll(): WorkerAccess {
  return { allowedKeys: [], profileName: null, isDefault: false, isAdminOverride: false }
}

/** A profile only narrows the baseline — never widens it. */
export function intersectWorkerProfileKeys(
  baselineKeys: readonly string[],
  profile: WorkerProfileAssignment | null,
): string[] {
  if (!profile) return normaliseWorkerPermissionKeys(baselineKeys)
  const baseline = new Set(normaliseWorkerPermissionKeys(baselineKeys))
  const profileKeys = normaliseWorkerPermissionKeys(profile.permissionKeys)
  return profileKeys.filter((key) => baseline.has(key))
}

export function resolveWorkerAccess(input: WorkerAccessInput): WorkerAccess {
  if (input.workProfile === 'ADMIN_ONLY') return denyAll()

  const role = input.role ?? ''
  if (role !== 'ADMIN' && role !== 'MANAGER' && role !== 'STAFF') return denyAll()
  const profile = input.profile ?? null

  // ADMIN and an unrestricted MANAGER bypass worker profiles entirely.
  if (role === 'ADMIN' || (role === 'MANAGER' && !input.restricted)) {
    return {
      allowedKeys: allWorkerPermissionKeys(),
      profileName: profile?.name ?? null,
      isDefault: profile === null,
      isAdminOverride: true,
    }
  }

  const baseline = baselineWorkerKeys({
    role,
    restricted: input.restricted,
    grants: input.grants,
  })

  if (!profile) {
    return {
      allowedKeys: baseline,
      profileName: null,
      isDefault: true,
      isAdminOverride: false,
    }
  }

  return {
    allowedKeys: intersectWorkerProfileKeys(baseline, profile),
    profileName: profile.name,
    isDefault: false,
    isAdminOverride: false,
  }
}

export function workerAccessAllows(access: WorkerAccess, key: string): boolean {
  return access.allowedKeys.includes(key)
}
