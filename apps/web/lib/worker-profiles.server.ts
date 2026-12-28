import { Prisma, prisma } from '@hospo-ops/db'
import { markWorkerProfileMigrationComplete } from '../../../packages/db/prisma/access-unification-migration'

/** Mark a newly created venue as already outside the legacy profile backfill. */
export async function markVenueWorkerProfilesMigrated(venueId: string): Promise<void> {
  await markWorkerProfileMigrationComplete(prisma, venueId)
}

/** Shared select for the admin worker-profile API payloads. */
export const WORKER_PROFILE_SELECT = {
  id: true,
  venueId: true,
  name: true,
  description: true,
  isActive: true,
  sortOrder: true,
  venue: { select: { id: true, name: true } },
  permissions: {
    where: { deletedAt: null },
    select: { permissionKey: true },
  },
  _count: { select: { assignments: { where: { deletedAt: null } } } },
} as const

/**
 * Replace-set the permission keys on a worker profile: added keys revive a
 * soft-deleted row in place (the unique pair spans soft deletes) and removed
 * keys are soft-deleted, never hard-deleted.
 */
export async function replaceWorkerProfilePermissions(
  tx: Prisma.TransactionClient,
  profileId: string,
  permissionKeys: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  if (permissionKeys.length > 0) {
    for (const permissionKey of permissionKeys) {
      await tx.workerProfilePermission.upsert({
        where: { profileId_permissionKey: { profileId, permissionKey } },
        create: { profileId, permissionKey },
        update: { deletedAt: null },
      })
    }
    await tx.workerProfilePermission.updateMany({
      where: {
        profileId,
        deletedAt: null,
        permissionKey: { notIn: [...permissionKeys] },
      },
      data: { deletedAt: now },
    })
    return
  }
  await tx.workerProfilePermission.updateMany({
    where: { profileId, deletedAt: null },
    data: { deletedAt: now },
  })
}
