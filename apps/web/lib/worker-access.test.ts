import { describe, expect, it } from 'vitest'
import {
  baselineWorkerKeys,
  EMPTY_WORKER_ACCESS,
  intersectWorkerProfileKeys,
  resolveWorkerAccess,
  workerAccessAllows,
} from './worker-access'
import { allWorkerPermissionKeys, WORKER_PERMISSION_KEYS, WORKER_PROFILE_PRESETS } from './worker-permissions/registry'

const ALL = allWorkerPermissionKeys()

describe('resolveWorkerAccess', () => {
  it('ADMIN always gets every worker key (override even with a profile)', () => {
    const access = resolveWorkerAccess({
      role: 'ADMIN',
      restricted: true,
      grants: [],
      profile: { name: 'TASKS ONLY', permissionKeys: ['worker.tasks.view'] },
    })
    expect(access.allowedKeys).toEqual(ALL)
    expect(access.isAdminOverride).toBe(true)
    expect(access.profileName).toBe('TASKS ONLY')
    expect(access.isDefault).toBe(false)
  })

  it('an unrestricted MANAGER bypasses profiles (literal override)', () => {
    const access = resolveWorkerAccess({
      role: 'MANAGER',
      restricted: false,
      grants: [],
      profile: { name: 'TASKS ONLY', permissionKeys: ['worker.tasks.view'] },
    })
    expect(access.allowedKeys).toEqual(ALL)
    expect(access.isAdminOverride).toBe(true)
  })

  it('a restricted MANAGER is baseline AND profile', () => {
    const noProfile = resolveWorkerAccess({
      role: 'MANAGER',
      restricted: true,
      grants: [],
      profile: null,
    })
    expect(noProfile.isDefault).toBe(true)
    expect(noProfile.isAdminOverride).toBe(false)
    expect(noProfile.allowedKeys).not.toContain('worker.tips.view')
    expect(noProfile.allowedKeys).toContain('worker.tasks.view')

    const withGrant = resolveWorkerAccess({
      role: 'MANAGER',
      restricted: true,
      grants: ['performance.tips.view', 'performance.tips.approve'],
      profile: { name: 'TIPS + TASKS', permissionKeys: ['worker.tips.view', 'worker.tips.approve', 'worker.tips.issue', 'worker.tasks.view'] },
    })
    // The issue key is limited by the grant baseline; the approve key survives.
    expect(withGrant.allowedKeys).toEqual(
      expect.arrayContaining(['worker.tips.view', 'worker.tips.approve', 'worker.tasks.view']),
    )
    expect(withGrant.allowedKeys).not.toContain('worker.tips.issue')
    expect(withGrant.allowedKeys).not.toContain('worker.kitchen.view')
  })

  it('floor STAFF with no profile get the legacy baseline (all screens except tips/training-status)', () => {
    const access = resolveWorkerAccess({ role: 'STAFF', restricted: false, grants: [], profile: null })
    expect(access.isDefault).toBe(true)
    expect(access.isAdminOverride).toBe(false)
    expect(access.profileName).toBeNull()
    expect(access.allowedKeys).not.toContain('worker.tips.view')
    expect(access.allowedKeys).not.toContain('worker.training-status.view')
    expect(access.allowedKeys).not.toContain('worker.team.view')
    expect(access.allowedKeys).toContain('worker.tasks.view')
    expect(access.allowedKeys).toContain('worker.kitchen.view')
  })

  it('floor STAFF with a profile are narrowed to the profile allow-list', () => {
    const access = resolveWorkerAccess({
      role: 'STAFF',
      restricted: false,
      grants: [],
      profile: { name: 'TASKS ONLY', permissionKeys: ['worker.tasks.view'] },
    })
    expect(access.allowedKeys).toEqual(['worker.tasks.view'])
    expect(access.profileName).toBe('TASKS ONLY')
    expect(access.isDefault).toBe(false)
  })

  it('profiles can never grant manager-only screens to floor staff (narrow-only)', () => {
    const access = resolveWorkerAccess({
      role: 'STAFF',
      restricted: false,
      grants: [],
      profile: {
        name: 'EVERYTHING',
        permissionKeys: [...ALL],
      },
    })
    expect(access.allowedKeys).not.toContain('worker.tips.view')
    expect(access.allowedKeys).not.toContain('worker.tips.approve')
    expect(access.allowedKeys).not.toContain('worker.tips.issue')
    expect(access.allowedKeys).not.toContain('worker.training-status.view')
    expect(access.allowedKeys).not.toContain('worker.team.view')
    expect(access.allowedKeys).toContain('worker.tasks.view')
  })

  it('manager-only keys are in the restricted manager baseline and presets never grant them', () => {
    const manager = resolveWorkerAccess({ role: 'MANAGER', restricted: true, grants: [], profile: null })
    expect(manager.allowedKeys).toContain('worker.team.view')
    expect(manager.allowedKeys).toContain('worker.training-status.view')
    const full = WORKER_PROFILE_PRESETS.find((p) => p.key === 'full')
    expect(full?.keys).toContain('worker.team.view')
    for (const key of ['floor-essentials', 'kitchen-crew']) {
      const preset = WORKER_PROFILE_PRESETS.find((p) => p.key === key)
      expect(preset?.keys).not.toContain('worker.team.view')
    }
    const admin = resolveWorkerAccess({ role: 'ADMIN', restricted: false, profile: null })
    expect(admin.allowedKeys).toContain('worker.team.view')
  })

  it('unknown profile keys are ignored and action keys imply view', () => {
    const access = resolveWorkerAccess({
      role: 'STAFF',
      restricted: false,
      profile: { name: 'KITCHEN', permissionKeys: ['worker.kitchen.status', 'worker.bogus.view'] },
    })
    expect(access.allowedKeys).toEqual(['worker.kitchen.view', 'worker.kitchen.status'])
  })

  it('a profile with no recognised keys denies everything', () => {
    const access = resolveWorkerAccess({
      role: 'STAFF',
      restricted: false,
      profile: { name: 'EMPTY', permissionKeys: [] },
    })
    expect(access.allowedKeys).toEqual([])
    expect(access.isDefault).toBe(false)
  })

  it('ADMIN_ONLY work profiles get nothing and are not an override', () => {
    const access = resolveWorkerAccess({
      role: 'ADMIN',
      restricted: false,
      workProfile: 'ADMIN_ONLY',
      profile: null,
    })
    expect(access).toEqual(EMPTY_WORKER_ACCESS)
    expect(access.isAdminOverride).toBe(false)
  })

  it('denies missing or unknown roles', () => {
    expect(resolveWorkerAccess({ role: null, restricted: false, profile: null })).toEqual(EMPTY_WORKER_ACCESS)
    expect(resolveWorkerAccess({ role: 'OWNER', restricted: false, profile: null })).toEqual(EMPTY_WORKER_ACCESS)
  })

  it('workerAccessAllows checks the resolved key set', () => {
    const access = resolveWorkerAccess({
      role: 'STAFF',
      restricted: false,
      profile: { name: 'TASKS', permissionKeys: ['worker.tasks.view'] },
    })
    expect(workerAccessAllows(access, 'worker.tasks.view')).toBe(true)
    expect(workerAccessAllows(access, 'worker.kitchen.view')).toBe(false)
  })
})

describe('baselineWorkerKeys / intersectWorkerProfileKeys', () => {
  it('baseline covers the whole registry for ADMIN and unrestricted managers', () => {
    expect(baselineWorkerKeys({ role: 'ADMIN', restricted: true })).toEqual(WORKER_PERMISSION_KEYS)
    expect(baselineWorkerKeys({ role: 'MANAGER', restricted: false })).toEqual(WORKER_PERMISSION_KEYS)
  })

  it('intersect keeps only baseline keys present in the profile', () => {
    expect(
      intersectWorkerProfileKeys(
        ['worker.tasks.view', 'worker.kitchen.view'],
        { name: 'X', permissionKeys: ['worker.tasks.view', 'worker.events.view'] },
      ),
    ).toEqual(['worker.tasks.view'])
    expect(intersectWorkerProfileKeys(['worker.tasks.view'], null)).toEqual(['worker.tasks.view'])
  })
})
