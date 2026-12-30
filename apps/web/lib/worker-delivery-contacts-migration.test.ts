import { describe, expect, it } from 'vitest'
import {
  PRE_EXISTING_WORKER_KEYS,
  WORKER_DELIVERY_CONTACTS_KEY,
  runWorkerDeliveryContactsMigration,
  type WorkerDeliveryContactsProfileRow,
  type WorkerDeliveryContactsStore,
} from '../../../packages/db/prisma/worker-delivery-contacts-migration'

function profile(
  id: string,
  permissionKeys: string[],
  over: Partial<WorkerDeliveryContactsProfileRow> = {},
): WorkerDeliveryContactsProfileRow {
  return {
    id,
    name: id.toUpperCase(),
    isActive: true,
    deletedAt: null,
    permissions: permissionKeys.map((permissionKey) => ({ permissionKey, deletedAt: null })),
    ...over,
  }
}

function fakeStore(rows: WorkerDeliveryContactsProfileRow[]) {
  const profiles = rows.map((row) => ({
    ...row,
    permissions: row.permissions.map((permission) => ({ ...permission })),
  }))
  const grants: Array<{ profileId: string; permissionKey: string }> = []
  const store: WorkerDeliveryContactsStore = {
    async listProfiles() {
      return profiles.map((row) => ({ ...row, permissions: row.permissions.map((p) => ({ ...p })) }))
    },
    async grantPermission(profileId, permissionKey) {
      grants.push({ profileId, permissionKey })
      const target = profiles.find((row) => row.id === profileId)!
      const existing = target.permissions.find((p) => p.permissionKey === permissionKey)
      if (existing) existing.deletedAt = null
      else target.permissions.push({ permissionKey, deletedAt: null })
    },
  }
  return { store, profiles, grants }
}

describe('worker delivery contacts boot migration (#663)', () => {
  it('grants only to live profiles holding every pre-existing worker key', async () => {
    expect(PRE_EXISTING_WORKER_KEYS).not.toContain(WORKER_DELIVERY_CONTACTS_KEY)
    expect(WORKER_DELIVERY_CONTACTS_KEY).toBe('worker.deliveries.contacts')

    const fake = fakeStore([
      profile('full', [...PRE_EXISTING_WORKER_KEYS]),
      profile('already', [...PRE_EXISTING_WORKER_KEYS, WORKER_DELIVERY_CONTACTS_KEY]),
      profile('floor', ['worker.tasks.view', 'worker.deliveries.view', 'worker.deliveries.record']),
      profile('inactive', [...PRE_EXISTING_WORKER_KEYS], { isActive: false }),
      profile('deleted', [...PRE_EXISTING_WORKER_KEYS], { deletedAt: new Date() }),
    ])

    const result = await runWorkerDeliveryContactsMigration(fake.store)

    expect(result.profilesGranted).toBe(1)
    expect(result.grantedProfileIds).toEqual(['full'])
    expect(fake.grants).toEqual([
      { profileId: 'full', permissionKey: WORKER_DELIVERY_CONTACTS_KEY },
    ])
    const floor = fake.profiles.find((p) => p.id === 'floor')!
    expect(floor.permissions.map((p) => p.permissionKey)).not.toContain(
      WORKER_DELIVERY_CONTACTS_KEY,
    )
  })

  it('does not revive a soft-deleted permission row revoked by an admin', async () => {
    const revokedAt = new Date()
    const fake = fakeStore([
      profile('full', [...PRE_EXISTING_WORKER_KEYS], {
        permissions: [
          ...PRE_EXISTING_WORKER_KEYS.map((permissionKey) => ({ permissionKey, deletedAt: null })),
          { permissionKey: WORKER_DELIVERY_CONTACTS_KEY, deletedAt: revokedAt },
        ],
      }),
    ])

    const first = await runWorkerDeliveryContactsMigration(fake.store)
    expect(first.profilesGranted).toBe(0)
    expect(first.grantedProfileIds).toEqual([])
    expect(fake.grants).toEqual([])

    const second = await runWorkerDeliveryContactsMigration(fake.store)
    expect(second.profilesGranted).toBe(0)
    expect(fake.grants).toEqual([])
    const row = fake.profiles[0].permissions.find(
      (p) => p.permissionKey === WORKER_DELIVERY_CONTACTS_KEY,
    )
    expect(row?.deletedAt).toEqual(revokedAt)
  })

  it('is idempotent on a second run', async () => {
    const fake = fakeStore([profile('full', [...PRE_EXISTING_WORKER_KEYS])])

    const first = await runWorkerDeliveryContactsMigration(fake.store)
    expect(first.profilesGranted).toBe(1)
    expect(fake.grants).toEqual([
      { profileId: 'full', permissionKey: WORKER_DELIVERY_CONTACTS_KEY },
    ])

    const second = await runWorkerDeliveryContactsMigration(fake.store)
    expect(second.profilesGranted).toBe(0)
    expect(fake.grants).toHaveLength(1)
    const granted = fake.profiles[0].permissions.find(
      (p) => p.permissionKey === WORKER_DELIVERY_CONTACTS_KEY,
    )
    expect(granted?.deletedAt).toBeNull()
  })

  it('leaves partial profiles untouched even when they hold a soft-deleted key', async () => {
    const revokedAt = new Date()
    const fake = fakeStore([
      profile('partial', ['worker.tasks.view'], {
        permissions: [
          { permissionKey: 'worker.tasks.view', deletedAt: null },
          { permissionKey: WORKER_DELIVERY_CONTACTS_KEY, deletedAt: revokedAt },
        ],
      }),
    ])

    const result = await runWorkerDeliveryContactsMigration(fake.store)
    expect(result.profilesGranted).toBe(0)
    expect(fake.grants).toEqual([])
  })
})
