import { describe, expect, it } from 'vitest'
import {
  EMPTY_WORKER_STAFF_BREACH_ACCESS,
  resolveWorkerStaffBreachAccessFromKeys,
} from './worker-staff-breach-access'

describe('resolveWorkerStaffBreachAccessFromKeys', () => {
  it('denies everything without the view key (own record still opens the screen)', () => {
    expect(resolveWorkerStaffBreachAccessFromKeys([], false)).toEqual(
      EMPTY_WORKER_STAFF_BREACH_ACCESS,
    )
    expect(resolveWorkerStaffBreachAccessFromKeys([], true)).toEqual({
      allowed: true,
      canViewAll: false,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: true,
    })
  })

  it('view opens the venue register; create/resolve are separate keys', () => {
    expect(resolveWorkerStaffBreachAccessFromKeys(['worker.breaches.view'], false)).toEqual({
      allowed: true,
      canViewAll: true,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: false,
    })
    expect(
      resolveWorkerStaffBreachAccessFromKeys(
        ['worker.breaches.view', 'worker.breaches.create', 'worker.breaches.resolve'],
        false,
      ),
    ).toEqual({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
      hasOwnRecord: false,
    })
  })
})
