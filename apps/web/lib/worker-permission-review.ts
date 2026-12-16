// New-worker-permission review prompt (#450). Pure and Prisma-free: the admin
// API, the WorkerProfilesPanel strip and the dashboard ATTENTION line all read
// the same diff. `unreviewed = WORKER_PERMISSION_KEYS \ reviewedKeys`; MARK
// REVIEWED persists the full current key set for the venue, so the prompt
// disappears until a later release adds another key.

import {
  isWorkerPermissionKey,
  workerPermissionLabel,
  WORKER_PERMISSION_KEYS,
} from '@/lib/worker-permissions/registry'

export interface WorkerPermissionReviewState {
  currentKeys: string[]
  reviewedKeys: string[]
  unreviewedKeys: string[]
  allReviewed: boolean
}

/** The per-venue review diff for the current worker registry. */
export function computeWorkerPermissionReview(
  reviewedKeysInput: readonly string[] | null | undefined,
): WorkerPermissionReviewState {
  const currentKeys = [...WORKER_PERMISSION_KEYS]
  const known = new Set(currentKeys)
  const reviewed = new Set(
    (reviewedKeysInput ?? []).filter(
      (key): key is string => typeof key === 'string' && known.has(key),
    ),
  )
  const reviewedKeys = currentKeys.filter((key) => reviewed.has(key))
  const unreviewedKeys = currentKeys.filter((key) => !reviewed.has(key))
  return {
    currentKeys,
    reviewedKeys,
    unreviewedKeys,
    allReviewed: unreviewedKeys.length === 0,
  }
}

/** The set persisted by MARK REVIEWED: every key in the current registry. */
export function currentWorkerPermissionKeySet(): string[] {
  return [...WORKER_PERMISSION_KEYS]
}

export interface WorkerReviewProfile {
  id: string
  name: string
  permissionKeys: readonly string[]
}

export interface UnreviewedKeyGap {
  key: string
  label: string
  /** Profiles that do NOT include this new key. */
  missingProfiles: { id: string; name: string }[]
}

/**
 * Which new/unreviewed keys are missing from which profiles. The dashboard and
 * panel both say that the legacy default (unassigned staff) already grants
 * these keys, so the manager can decide whether each profile should include
 * them.
 */
export function unreviewedWorkerKeyGaps(
  profiles: readonly WorkerReviewProfile[],
  unreviewedKeys: readonly string[],
): UnreviewedKeyGap[] {
  return unreviewedKeys
    .filter((key) => isWorkerPermissionKey(key))
    .map((key) => ({
      key,
      label: workerPermissionLabel(key),
      missingProfiles: profiles
        .filter((profile) => !profile.permissionKeys.includes(key))
        .map((profile) => ({ id: profile.id, name: profile.name })),
    }))
}
