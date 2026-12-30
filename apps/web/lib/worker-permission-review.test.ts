import { describe, expect, it } from 'vitest'
import {
  computeWorkerPermissionReview,
  currentWorkerPermissionKeySet,
  unreviewedWorkerKeyGaps,
} from './worker-permission-review'
import { WORKER_PERMISSION_KEYS, workerPermissionLabel } from './worker-permissions/registry'

describe('computeWorkerPermissionReview', () => {
  it('treats every current key as unreviewed when the venue has no review marker', () => {
    const review = computeWorkerPermissionReview([])
    expect(review.unreviewedKeys).toEqual(WORKER_PERMISSION_KEYS)
    expect(review.reviewedKeys).toEqual([])
    expect(review.allReviewed).toBe(false)
  })

  it('clears the prompt once every current key is reviewed', () => {
    const review = computeWorkerPermissionReview(currentWorkerPermissionKeySet())
    expect(review.unreviewedKeys).toEqual([])
    expect(review.reviewedKeys).toEqual(WORKER_PERMISSION_KEYS)
    expect(review.allReviewed).toBe(true)
  })

  it('treats keys added after a review as unreviewed and ignores unknown/old keys', () => {
    const reviewed = WORKER_PERMISSION_KEYS.slice(0, WORKER_PERMISSION_KEYS.length - 1)
    const review = computeWorkerPermissionReview([...reviewed, 'worker.removed.old'])
    expect(review.unreviewedKeys).toEqual([
      WORKER_PERMISSION_KEYS[WORKER_PERMISSION_KEYS.length - 1],
    ])
    expect(review.reviewedKeys).toEqual(reviewed)
    expect(review.allReviewed).toBe(false)
  })

  it('tolerates null / corrupt reviewed values', () => {
    expect(computeWorkerPermissionReview(null).unreviewedKeys).toEqual(WORKER_PERMISSION_KEYS)
    expect(computeWorkerPermissionReview(undefined).allReviewed).toBe(false)
  })

  it('flags the new staff-directory contacts and call keys until reviewed (#665)', () => {
    const oldKeys = WORKER_PERMISSION_KEYS.filter(
      (key) => key !== 'worker.team.contacts' && key !== 'worker.team.call',
    )
    const review = computeWorkerPermissionReview(oldKeys)
    expect(review.unreviewedKeys).toEqual(['worker.team.contacts', 'worker.team.call'])
    expect(review.allReviewed).toBe(false)
  })
})

describe('unreviewedWorkerKeyGaps', () => {
  it('names the profiles missing each unreviewed key and uses registry labels', () => {
    const key = 'worker.kitchen.view'
    const gaps = unreviewedWorkerKeyGaps(
      [
        { id: 'p1', name: 'TASKS ONLY', permissionKeys: ['worker.tasks.view'] },
        { id: 'p2', name: 'FULL FLOOR', permissionKeys: [key] },
      ],
      [key],
    )
    expect(gaps).toEqual([
      {
        key,
        label: workerPermissionLabel(key),
        missingProfiles: [{ id: 'p1', name: 'TASKS ONLY' }],
      },
    ])
  })

  it('reports no gaps when every profile includes the key or there are no profiles', () => {
    expect(
      unreviewedWorkerKeyGaps(
        [{ id: 'p1', name: 'FULL', permissionKeys: ['worker.tasks.view'] }],
        ['worker.tasks.view'],
      )[0].missingProfiles,
    ).toEqual([])
    expect(unreviewedWorkerKeyGaps([], ['worker.tasks.view'])[0].missingProfiles).toEqual([])
  })
})
