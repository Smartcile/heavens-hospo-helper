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
  resolveAccess,
  sessionGrantedAreas,
  staffHasPermission,
} from './permissions'
import { PERMISSION_TREE } from './permissions/registry'

function session(user: Record<string, unknown> | null): Session | null {
  return user ? ({ user } as unknown as Session) : null
}

const ADMIN = session({ id: 'a1', venueId: 'v1', availableVenueIds: ['v1'] })
const MANAGER = session({ id: 'm1', venueId: 'v1', availableVenueIds: ['v1', 'v2'] })
const STAFF = session({ id: 's1', venueId: 'v1', availableVenueIds: ['v1'] })

interface MockRole {
  venueId: string
  permissionKeys?: string[]
  deletedAt?: Date | null
  isActive?: boolean
}

function mockStaff(opts: {
  active?: boolean
  deleted?: boolean
  roles?: MockRole[]
  missing?: boolean
}) {
  if (opts.missing) {
    staffFindUnique.mockResolvedValue(null)
    return
  }
  staffFindUnique.mockImplementation(
    async ({ select }: { select: { accessRoles?: { where?: { venueId?: string } } } }) => {
      const venueId = select.accessRoles?.where?.venueId ?? ''
      return {
        isActive: opts.active ?? true,
        deletedAt: opts.deleted ? new Date() : null,
        accessRoles: (opts.roles ?? [])
          .filter((role) => role.venueId === venueId)
          .map((role) => ({
            role: {
              deletedAt: role.deletedAt ?? null,
              isActive: role.isActive ?? true,
              permissions: (role.permissionKeys ?? []).map((permissionKey) => ({ permissionKey })),
            },
          })),
      }
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockStaff({ roles: [{ venueId: 'v1', permissionKeys: ['team.staff.view'] }] })
})

describe('resolveAccess', () => {
  it('is pure key-set membership — no role label or bypass exists anymore', () => {
    expect(resolveAccess(['team.staff.view'], 'team.staff.view')).toBe(true)
    expect(resolveAccess(['team.staff.view'], 'team.staff.edit')).toBe(false)
    expect(resolveAccess([], 'anything.at.all')).toBe(false)
  })
})

describe('canAccessAtVenue', () => {
  it('checks the live Access Role keys at the PASSED venue', async () => {
    mockStaff({
      roles: [
        { venueId: 'v1', permissionKeys: ['team.licences.view'] },
        { venueId: 'v2', permissionKeys: ['ops.inventory.view'] },
      ],
    })
    await expect(canAccessAtVenue(MANAGER, 'v2', 'ops.inventory.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(false)
    await expect(canAccessAtVenue(ADMIN, 'v1', 'ops.inventory.view')).resolves.toBe(false)
  })

  it('does not auto-bypass a session based on the old role label', async () => {
    mockStaff({ roles: [] })
    await expect(canAccessAtVenue(ADMIN, 'v1', 'anything.at.all')).resolves.toBe(false)
  })

  it('fails closed with no venue, missing session or missing staff row', async () => {
    await expect(canAccessAtVenue(MANAGER, null, 'team.licences.view')).resolves.toBe(false)
    await expect(canAccessAtVenue(null, 'v1', 'team.licences.view')).resolves.toBe(false)
    mockStaff({ missing: true })
    await expect(canAccessAtVenue(MANAGER, 'v1', 'team.licences.view')).resolves.toBe(false)
  })

  it('fails closed for an inactive or deleted staff member', async () => {
    mockStaff({ active: false, roles: [{ venueId: 'v1', permissionKeys: ['team.licences.view'] }] })
    await expect(canAccessAtVenue(MANAGER, 'v1', 'team.licences.view')).resolves.toBe(false)
    mockStaff({ deleted: true, roles: [{ venueId: 'v1', permissionKeys: ['team.licences.view'] }] })
    await expect(canAccessAtVenue(MANAGER, 'v1', 'team.licences.view')).resolves.toBe(false)
  })
})

describe('effectiveGrants', () => {
  it('returns the union of permission keys on live Access Roles at that venue only', async () => {
    mockStaff({
      roles: [
        {
          venueId: 'v1',
          permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
        },
        { venueId: 'v2', permissionKeys: ['ops.inventory.view'] },
      ],
    })
    const atV1 = await effectiveGrants('m1', 'v1')
    expect(atV1.grants).toEqual(
      expect.arrayContaining(['calendar.calendar.view', 'performance.parking.view']),
    )
    expect(atV1.grants).not.toContain('ops.inventory.view')

    const atV2 = await effectiveGrants('m1', 'v2')
    expect(atV2.grants).toEqual(['ops.inventory.view'])
  })

  it('ignores soft-deleted or inactive roles', async () => {
    mockStaff({
      roles: [
        { venueId: 'v1', permissionKeys: ['calendar.calendar.view'], deletedAt: new Date() },
        { venueId: 'v1', permissionKeys: ['performance.parking.view'], isActive: false },
      ],
    })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({ grants: [] })
  })

  it('ignores legacy StaffPermission rows (no manual grants)', async () => {
    mockStaff({ roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view'] }] })
    await expect(effectiveGrants('m1', 'v1')).resolves.toEqual({
      grants: ['calendar.calendar.view'],
    })
  })
})

describe('staffHasPermission', () => {
  it('resolves role keys at the venue through the shared resolver', async () => {
    mockStaff({
      roles: [
        { venueId: 'v1', permissionKeys: ['performance.giftcards.redeem', 'team.breaches.review'] },
      ],
    })
    await expect(staffHasPermission('m1', 'v1', 'performance.giftcards.redeem')).resolves.toBe(true)
    await expect(staffHasPermission('m1', 'v1', 'team.breaches.review')).resolves.toBe(true)
    await expect(staffHasPermission('m1', 'v1', 'calendar.calendar.view')).resolves.toBe(false)
  })
})

describe('sessionGrantedAreas', () => {
  it('derives areas from the live Access Role keys at the venue', async () => {
    mockStaff({
      roles: [
        {
          venueId: 'v1',
          permissionKeys: ['calendar.calendar.view', 'performance.parking.view'],
        },
      ],
    })
    const areas = await sessionGrantedAreas(MANAGER, 'v1')
    expect(areas).toEqual(expect.arrayContaining(['calendar', 'performance']))
    expect(areas).not.toContain('ops')
  })

  it('returns every area for a FULL ACCESS role and fails closed with no role', async () => {
    const allKeys = PERMISSION_TREE.flatMap((a) =>
      a.subAreas.flatMap((s) => s.functions.map((f) => `${a.key}.${s.key}.${f.key}`)),
    )
    mockStaff({ roles: [{ venueId: 'v1', permissionKeys: allKeys }] })
    expect(await sessionGrantedAreas(MANAGER, 'v1')).toEqual(PERMISSION_TREE.map((a) => a.key))

    mockStaff({ roles: [] })
    expect(await sessionGrantedAreas(MANAGER, null)).toEqual([])
    expect(await sessionGrantedAreas(MANAGER, 'v1')).toEqual([])
  })
})

describe('canManageFtp / guardFtpManage', () => {
  it('requires the settings.integrations.manage key (no role bypass)', async () => {
    mockStaff({
      roles: [{ venueId: 'v1', permissionKeys: ['settings.integrations.manage'] }],
    })
    await expect(canManageFtp(ADMIN)).resolves.toBe(true)
    await expect(guardFtpManage(ADMIN)).resolves.toBeNull()

    mockStaff({
      roles: [{ venueId: 'v1', permissionKeys: ['calendar.calendar.view', 'performance.parking.view'] }],
    })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
    expect((await guardFtpManage(MANAGER))?.status).toBe(403)
  })

  it('refuses a missing session and a staff row that cannot be resolved', async () => {
    await expect(canManageFtp(null)).resolves.toBe(false)
    expect((await guardFtpManage(null))?.status).toBe(403)
    mockStaff({ missing: true })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })
})
