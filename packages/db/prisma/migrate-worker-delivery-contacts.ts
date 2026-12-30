/**
 * Grants `worker.deliveries.contacts` (#663) to live Worker Profiles that hold
 * every pre-existing worker key (full-access/manager profiles). Partial/floor
 * profiles and profiles with a revoked (soft-deleted) row are untouched. Must
 * run AFTER `prisma db push`; idempotent.
 *
 *   npm run db:migrate-worker-delivery-contacts
 */

import { prisma } from '../index'
import {
  runWorkerDeliveryContactsMigration,
  WORKER_DELIVERY_CONTACTS_KEY,
  type WorkerDeliveryContactsStore,
} from './worker-delivery-contacts-migration'

function prismaStore(): WorkerDeliveryContactsStore {
  return {
    listProfiles: () =>
      prisma.workerProfile.findMany({
        where: { deletedAt: null, isActive: true },
        select: {
          id: true,
          name: true,
          isActive: true,
          deletedAt: true,
          permissions: { select: { permissionKey: true, deletedAt: true } },
        },
      }),
    async grantPermission(profileId, permissionKey) {
      await prisma.workerProfilePermission.upsert({
        where: { profileId_permissionKey: { profileId, permissionKey } },
        update: { deletedAt: null },
        create: { profileId, permissionKey },
      })
    },
  }
}

async function main() {
  const result = await runWorkerDeliveryContactsMigration(prismaStore())
  console.log(
    `[worker-delivery-contacts] checked ${result.profilesChecked} profile(s); ` +
      `granted ${WORKER_DELIVERY_CONTACTS_KEY} to ${result.profilesGranted} full-access profile(s)` +
      (result.grantedProfileIds.length > 0 ? ` (${result.grantedProfileIds.join(', ')})` : ''),
  )
}

main()
  .catch((e) => {
    console.error('[worker-delivery-contacts] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
