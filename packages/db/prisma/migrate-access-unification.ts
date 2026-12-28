/**
 * Unifies legacy access settings into Access Roles + Worker Profiles (#631).
 * Must run AFTER `prisma db push` and BEFORE the seed. Idempotent: existing
 * OWNER/default profiles are left untouched (never re-grants removed keys) and
 * later access/profile edits are not overwritten.
 *
 *   npm run db:migrate-access-unification
 */

import { prisma } from '../index'
import { venueSharesScope } from '../../../apps/web/lib/venue-sharing'
import {
  createAccessUnificationStore,
  runAccessUnificationMigration,
} from './access-unification-migration'

async function main() {
  const result = await runAccessUnificationMigration(createAccessUnificationStore(prisma))

  console.log(
    `[access-unification] processed ${result.venuesProcessed} venue(s); ` +
      `OWNER created ${result.ownerRolesCreated}, revived ${result.ownerRolesRevived}; ` +
      `default profiles created ${result.defaultWorkerProfilesCreated}, revived ${result.defaultWorkerProfilesRevived}; ` +
      `access roles created ${result.accessRolesCreated}, assigned ${result.accessRoleAssignmentsSet}, preserved ${result.accessRoleAssignmentsPreserved}; ` +
      `manual grants folded ${result.manualPermissionsCleared}; ` +
      `worker profiles created ${result.workerProfilesCreated}, assigned ${result.workerProfileAssignmentsSet}, preserved ${result.workerProfileAssignmentsPreserved}; ` +
      `skipped ${result.staffSkippedDeleted} deleted, ${result.staffSkippedAdminOnly} ADMIN_ONLY`,
  )
}

main()
  .catch((e) => {
    console.error('[access-unification] migration failed', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
