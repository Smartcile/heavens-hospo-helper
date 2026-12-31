/**
 * One-off boot backfill for #663 (`worker.deliveries.contacts`).
 *
 * Existing venues are not retroactively granted new worker permission keys
 * (#631). To keep full-access/manager profiles able to see supplier contact &
 * rep details without a manual tick, grant the key ONLY to live Worker
 * Profiles that already hold every pre-existing worker key. Partial/custom
 * profiles and floor presets are left untouched. Idempotent — profiles that
 * already have any row for the key (live or soft-deleted) are skipped, so a
 * revoked key is never resurrected on the next boot.
 */

import {
  normaliseWorkerPermissionKeys,
  WORKER_PERMISSION_KEYS,
} from '../../../apps/web/lib/worker-permissions/registry'

export const WORKER_DELIVERY_CONTACTS_KEY = 'worker.deliveries.contacts'

/** Worker keys added after this one-off migration (#665) — not part of the
 *  "held every pre-existing key" snapshot. */
const LATER_WORKER_KEYS = new Set([
  WORKER_DELIVERY_CONTACTS_KEY,
  'worker.team.contacts',
  'worker.team.call',
])

/** Every worker key that existed before this migration. */
export const PRE_EXISTING_WORKER_KEYS: string[] = WORKER_PERMISSION_KEYS.filter(
  (key) => !LATER_WORKER_KEYS.has(key),
)

export interface WorkerDeliveryContactsProfileRow {
  id: string
  name: string
  isActive: boolean
  deletedAt: Date | string | null
  permissions: Array<{ permissionKey: string; deletedAt?: Date | string | null }>
}

export interface WorkerDeliveryContactsStore {
  listProfiles(): Promise<WorkerDeliveryContactsProfileRow[]>
  grantPermission(profileId: string, permissionKey: string): Promise<void>
}

export interface WorkerDeliveryContactsReport {
  profilesChecked: number
  profilesGranted: number
  grantedProfileIds: string[]
}

export async function runWorkerDeliveryContactsMigration(
  store: WorkerDeliveryContactsStore,
): Promise<WorkerDeliveryContactsReport> {
  const profiles = await store.listProfiles()
  const grantedProfileIds: string[] = []

  for (const profile of profiles) {
    if (profile.deletedAt || profile.isActive === false) continue
    // Any existing row for the key — live or soft-deleted (revoked by an admin)
    // — means this profile is already handled. Never revive a revoked grant.
    if (
      profile.permissions.some(
        (permission) => permission.permissionKey === WORKER_DELIVERY_CONTACTS_KEY,
      )
    ) {
      continue
    }

    const liveKeys = profile.permissions
      .filter((permission) => !permission.deletedAt)
      .map((permission) => permission.permissionKey)
    const normalised = new Set(normaliseWorkerPermissionKeys(liveKeys))
    const holdsAllPreExisting = PRE_EXISTING_WORKER_KEYS.every((key) => normalised.has(key))
    if (!holdsAllPreExisting) continue

    await store.grantPermission(profile.id, WORKER_DELIVERY_CONTACTS_KEY)
    grantedProfileIds.push(profile.id)
  }

  return {
    profilesChecked: profiles.length,
    profilesGranted: grantedProfileIds.length,
    grantedProfileIds,
  }
}
