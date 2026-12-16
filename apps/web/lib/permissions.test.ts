import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from 'next-auth'

const { staffFindUnique } = vi.hoisted(() => ({
  staffFindUnique: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
  },
}))

import {
  canAccessAtVenue,
  canManageFtp,
  effectiveGrants,
  guardFtpManage,
  sessionGrantedAreas,
  staffHasPermission,
} from './permissions'
import { PERMISSION_TREE } from './permissions/registry'

function session(user: Record<string, unknown> | null): Session | null {
  return user ? ({ user } as unknown as Session) : null
}

const ADMIN = session({ id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] })
const MANAGER = session({ id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] })
const STAFF = session({ id: 's1', role: 'STAFF', venueId: 'v1', availableVenueIds: ['v1'] })

interface MockRole {
  venueId: string
  permissionKeys?: string[]
  deletedAt?: Date | null
  isActive?: boolean
}

function mockStaff(opts: {
  role?: string
  restricted?: boolean
  permissionsByVenue?: Record<string, string[]>
  roles?: MockRole[]
  missing?: boolean
}) {
  if (opts.missing) {
    staffFindUnique.mockResolvedValue(null)
    return
  }
  staffFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) => {
    const permissionsSelect = select.permissions as { where?: { venueId?: string } } | undefined
    const venueId = permissionsSelect?.where?.venueId ?? ''
    return {
      role: opts.role ?? 'MANAGER',
      restricted: opts.restricted ?? false,
      permissions: (opts.permissionsByVenue?.[venueId] ?? []).map((permissionKey) => ({
        permissionKey,
      })),
      accessRoles: (opts.roles ?? []).map((role) => ({
        venueId: role.venueId,
        role: {
          deletedAt: role.deletedAt ?? null,
          isActive: role.isActive ?? true,
          permissions: (role.permissionKeys ?? []).map((permissionKey) => ({ permissionKey })),
        },
      })),
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockStaff({ restricted: false })
})

describe('canAccessAtVenue', () => {
  it('allows an admin and floor STAFF never, without a staff lookup', async () => {
    await expect(canAccessAtVenue(ADMIN, 'v2', 'team.licences.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(STAFF, 'v2', 'team.licences.view')).resolves.toBe(false)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('allows an unrestricted manager with no role', async () => {
    mockStaff({ restricted: false })
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(true)
  })

  it('checks a restricted manager at the PASSED venue', async () => {
    mockStaff({
      restricted: true,
      permissionsByVenue: { v2: ['team.licences.view'] },
    })
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v2', 'ops.inventory.view')).resolves.toBe(false)
  })

  it('refuses a restricted manager without the grant at that venue', async () => {
    mockStaff({ restricted: true })
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(false)
  })

  it('fails closed for a restricted manager when no venue is supplied', async () => {
    mockStaff({ restricted: true, permissionsByVenue: { v2: ['team.licences.view'] } })
    await expect(canAccessAtVenue(MANAGER, null, 'team.licences.view')).resolves.toBe(false)
  })

  it('refuses a missing session', async () => {
    await expect(canAccessAtVenue(null, 'v1', 'team.licences.view')).resolves.toBe(false)
  })
})

describe('effectiveGrants — custom access roles (#451)', () => {
  it('makes a manager with a live role effectively restricted without touching Staff.restricted', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view', 'performance.parking.view'] }],
    })
    const access = await effectiveGrants('m1', 'v1')
    expect(access.restricted).toBe(true)
    expect(access.grants).toEqual(
      expect.arrayContaining(['calendar.calendar.view', 'performance.parking.view']),
    )
    await expect(canAccessAtVenue(MANAGER, 'v1', 'calendar.calendar.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v1', 'performance.parking.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v1', 'ops.inventory.view')).resolves.toBe(false)
  })

  it('unions role keys with manual StaffPermission grants', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'] }],
      permissionsByVenue: { v1: ['performance.parking.view'] },
    })
    await expect(canAccessAtVenue(MANAGER, 'v1', 'calendar.calendar.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v1', 'performance.parking.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v1', 'team.staff.view')).resolves.toBe(false)
  })

  it('does not grant a role assigned at venue A when checked at venue B', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'] }],
    })
    // The live role still makes the account effectively restricted at B, but
    // its keys belong to v1 only.
    const atB = await effectiveGrants('m1', 'v2')
    expect(atB.restricted).toBe(true)
    expect(atB.grants).not.toContain('calendar.calendar.view')
    await expect(canAccessAtVenue(MANAGER, 'v2', 'calendar.calendar.view')).resolves.toBe(false)

    await expect(canAccessAtVenue(MANAGER, 'v1', 'calendar.calendar.view')).resolves.toBe(true)
  })

  it('ignores a soft-deleted or inactive role (and a deleted assignment)', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'], deletedAt: new Date() }],
    })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({ restricted: false, grants: [] })

    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'], isActive: false }],
    })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({ restricted: false, grants: [] })

    // Soft-deleted StaffAccessRole rows are filtered out by the query.
    mockStaff({ restricted: false, roles: [] })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({ restricted: false, grants: [] })
  })

  it('keeps an unrestricted manager unchanged and ADMIN bypassing', async () => {
    mockStaff({ restricted: false })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({ restricted: false, grants: [] })
    await expect(canAccessAtVenue(MANAGER, 'v1', 'anything.at.all')).resolves.toBe(true)

    mockStaff({ role: 'ADMIN', restricted: true, roles: [{ venueId: 'v1' }] })
    await expect(canAccessAtVenue(ADMIN, 'v1', 'anything.at.all')).resolves.toBe(true)
  })

  it('fails closed when the staff row cannot be resolved', async () => {
    mockStaff({ missing: true })
    await expect(effectiveGrants('missing', 'v1')).resolves.toEqual({ restricted: true, grants: [] })
  })
})

describe('staffHasPermission', () => {
  it('resolves role keys and manual grants through the shared resolver', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['performance.giftcards.redeem'] }],
      permissionsByVenue: { v1: ['team.breaches.review'] },
    })
    await expect(staffHasPermission('m1', 'v1', 'performance.giftcards.redeem')).resolves.toBe(true)
    await expect(staffHasPermission('m1', 'v1', 'team.breaches.review')).resolves.toBe(true)
    await expect(staffHasPermission('m1', 'v1', 'calendar.calendar.view')).resolves.toBe(false)
  })
})

describe('sessionGrantedAreas', () => {
  it('derives areas from role keys and manual grants for a restricted manager', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'] }],
      permissionsByVenue: { v1: ['performance.parking.view'] },
    })
    const areas = await sessionGrantedAreas(MANAGER, 'v1')
    expect(areas).toEqual(expect.arrayContaining(['calendar', 'performance']))
    expect(areas).not.toContain('ops')
  })

  it('returns every area for an unrestricted manager', async () => {
    mockStaff({ restricted: false })
    expect(await sessionGrantedAreas(MANAGER, 'v1')).toEqual(PERMISSION_TREE.map((a) => a.key))
  })

  it('fails closed for a restricted manager with no resolved venue', async () => {
    mockStaff({ restricted: true })
    expect(await sessionGrantedAreas(MANAGER, null)).toEqual([])
  })
})

describe('canManageFtp', () => {
  it('allows an admin without a staff lookup', async () => {
    await expect(canManageFtp(ADMIN)).resolves.toBe(true)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('allows an unrestricted manager', async () => {
    mockStaff({ restricted: false })
    await expect(canManageFtp(MANAGER)).resolves.toBe(true)
  })

  it('refuses a restricted manager even with other grants', async () => {
    mockStaff({
      restricted: true,
      permissionsByVenue: { v1: ['calendar.calendar.view'] },
    })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses a manager holding a custom role (effectively restricted)', async () => {
    mockStaff({
      restricted: false,
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view', 'performance.parking.view'] }],
    })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses a manager whose staff row cannot be resolved', async () => {
    mockStaff({ missing: true })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses floor staff without a staff lookup', async () => {
    await expect(canManageFtp(STAFF)).resolves.toBe(false)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('refuses a missing session', async () => {
    await expect(canManageFtp(null)).resolves.toBe(false)
  })
})

describe('guardFtpManage', () => {
  it('lets an admin through', async () => {
    await expect(guardFtpManage(ADMIN)).resolves.toBeNull()
  })

  it('returns a 403 for a restricted manager', async () => {
    mockStaff({ restricted: true })
    const res = await guardFtpManage(MANAGER)
    expect(res?.status).toBe(403)
    expect(await res?.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns a 403 for a role-restricted manager', async () => {
    mockStaff({ restricted: false, roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'] }] })
    expect((await guardFtpManage(MANAGER))?.status).toBe(403)
  })

  it('returns a 403 without a session', async () => {
    expect((await guardFtpManage(null))?.status).toBe(403)
  })
})
