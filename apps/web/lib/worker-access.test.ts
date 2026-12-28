import { describe, expect, it } from 'vitest'
import {
  EMPTY_WORKER_ACCESS,
  resolveWorkerAccess,
  workerAccessAllows,
} from './worker-access'

describe('resolveWorkerAccess', () => {
  it('grants exactly the assigned profile keys (no role override)', () => {
    const access = resolveWorkerAccess({
      profile: {
        name: 'TASKS ONLY',
        permissionKeys: ['worker.tasks.view', 'worker.tasks.author'],
      },
    })
    expect(access.allowedKeys).toEqual(['worker.tasks.view', 'worker.tasks.author'])
    expect(access.profileName).toBe('TASKS ONLY')
    expect(access.isDefault).toBe(false)
    expect(access.isAdminOverride).toBe(false)
  })

  it('denies everything with no assigned profile (no legacy default)', () => {
    expect(resolveWorkerAccess({ profile: null })).toEqual(EMPTY_WORKER_ACCESS)
    expect(resolveWorkerAccess({})).toEqual(EMPTY_WORKER_ACCESS)
  })

  it('ignores unknown keys and action keys imply their area view', () => {
    const access = resolveWorkerAccess({
      profile: { name: 'KITCHEN', permissionKeys: ['worker.kitchen.status', 'worker.bogus.view'] },
    })
    expect(access.allowedKeys).toEqual(['worker.kitchen.view', 'worker.kitchen.status'])
  })

  it('a profile with no recognised keys denies everything', () => {
    const access = resolveWorkerAccess({ profile: { name: 'EMPTY', permissionKeys: [] } })
    expect(access.allowedKeys).toEqual([])
    expect(access.isDefault).toBe(false)
  })

  it('a full-access profile grants manager-only screens too (profile grants)', () => {
    const access = resolveWorkerAccess({
      profile: {
        name: 'EVERYTHING',
        permissionKeys: [
          'worker.tips.view',
          'worker.tips.approve',
          'worker.training-status.view',
          'worker.team.view',
          'worker.breaches.view',
          'worker.breaches.create',
        ],
      },
    })
    expect(access.allowedKeys).toEqual(
      expect.arrayContaining([
        'worker.tips.view',
        'worker.tips.approve',
        'worker.training-status.view',
        'worker.team.view',
        'worker.breaches.view',
        'worker.breaches.create',
      ]),
    )
  })

  it('workerAccessAllows checks the resolved key set', () => {
    const access = resolveWorkerAccess({
      profile: { name: 'TASKS', permissionKeys: ['worker.tasks.view'] },
    })
    expect(workerAccessAllows(access, 'worker.tasks.view')).toBe(true)
    expect(workerAccessAllows(access, 'worker.kitchen.view')).toBe(false)
  })
})
