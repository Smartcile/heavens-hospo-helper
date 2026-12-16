import { describe, expect, it } from 'vitest'
import {
  EMPTY_WORKER_STAFF_BREACH_ACCESS,
  resolveWorkerStaffBreachAccess,
} from './worker-staff-breach-access'

const base = { restricted: false, grants: [] as string[], hasOwnRecord: false }

describe('resolveWorkerStaffBreachAccess', () => {
  it('denies everything when there is no session role', () => {
    expect(resolveWorkerStaffBreachAccess({ ...base, role: null })).toEqual(
      EMPTY_WORKER_STAFF_BREACH_ACCESS,
    )
  })

  it('ADMIN always gets the register, even restricted with no grants', () => {
    expect(
      resolveWorkerStaffBreachAccess({ role: 'ADMIN', restricted: true, grants: [], hasOwnRecord: false }),
    ).toEqual({ allowed: true, canViewAll: true, canCreate: true, canResolve: true, hasOwnRecord: false })
  })

  it('an unrestricted MANAGER keeps legacy full access', () => {
    expect(resolveWorkerStaffBreachAccess({ ...base, role: 'MANAGER' })).toMatchObject({
      allowed: true,
      canViewAll: true,
      canCreate: true,
      canResolve: true,
    })
  })

  it('a restricted MANAGER gets only the granted functions', () => {
    const access = resolveWorkerStaffBreachAccess({
      role: 'MANAGER',
      restricted: true,
      grants: ['team.staffbreaches.view'],
      hasOwnRecord: false,
    })
    expect(access).toEqual({
      allowed: true,
      canViewAll: true,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: false,
    })
  })

  it('a restricted MANAGER with no grants is denied unless they have their own record', () => {
    expect(
      resolveWorkerStaffBreachAccess({ role: 'MANAGER', restricted: true, grants: [], hasOwnRecord: false })
        .allowed,
    ).toBe(false)
    expect(
      resolveWorkerStaffBreachAccess({ role: 'MANAGER', restricted: true, grants: [], hasOwnRecord: true })
        .allowed,
    ).toBe(true)
  })

  it('a restricted MANAGER needs the create / resolve grants for those actions', () => {
    const access = resolveWorkerStaffBreachAccess({
      role: 'MANAGER',
      restricted: true,
      grants: ['team.staffbreaches.view', 'team.staffbreaches.create', 'team.staffbreaches.resolve'],
      hasOwnRecord: false,
    })
    expect(access.canCreate).toBe(true)
    expect(access.canResolve).toBe(true)
  })

  it('floor STAFF only ever see their own record, even with grants', () => {
    const granted = resolveWorkerStaffBreachAccess({
      role: 'STAFF',
      restricted: false,
      grants: ['team.staffbreaches.view', 'team.staffbreaches.create', 'team.staffbreaches.resolve'],
      hasOwnRecord: false,
    })
    expect(granted).toEqual({
      allowed: false,
      canViewAll: false,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: false,
    })

    expect(
      resolveWorkerStaffBreachAccess({ role: 'STAFF', restricted: false, grants: [], hasOwnRecord: true }),
    ).toEqual({
      allowed: true,
      canViewAll: false,
      canCreate: false,
      canResolve: false,
      hasOwnRecord: true,
    })
  })
})
