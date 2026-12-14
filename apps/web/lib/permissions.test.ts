import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from 'next-auth'

const { staffFindUnique, permissionFindUnique } = vi.hoisted(() => ({
  staffFindUnique: vi.fn(),
  permissionFindUnique: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    staff: { findUnique: staffFindUnique },
    staffPermission: { findUnique: permissionFindUnique },
  },
}))

import { canAccessAtVenue, canManageFtp, guardFtpManage } from './permissions'

function session(user: Record<string, unknown> | null): Session | null {
  return user ? ({ user } as unknown as Session) : null
}

const ADMIN = session({ id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] })
const MANAGER = session({ id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] })
const STAFF = session({ id: 's1', role: 'STAFF', venueId: 'v1', availableVenueIds: ['v1'] })

beforeEach(() => {
  vi.clearAllMocks()
  staffFindUnique.mockResolvedValue({ restricted: false })
  permissionFindUnique.mockResolvedValue({ id: 'p1' })
})

describe('canAccessAtVenue', () => {
  it('allows an admin and floor STAFF never, without a staff lookup', async () => {
    await expect(canAccessAtVenue(ADMIN, 'v2', 'team.licences.view')).resolves.toBe(true)
    await expect(canAccessAtVenue(STAFF, 'v2', 'team.licences.view')).resolves.toBe(false)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('allows an unrestricted manager without a permission lookup', async () => {
    staffFindUnique.mockResolvedValue({ restricted: false })
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(true)
    expect(permissionFindUnique).not.toHaveBeenCalled()
  })

  it('checks a restricted manager at the PASSED venue, not the cookie/home venue', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    permissionFindUnique.mockResolvedValue({ id: 'p1' })

    // The manager's home venue is v1, but this read is for v2 — the grant must
    // be looked up at v2.
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(true)
    expect(permissionFindUnique).toHaveBeenCalledWith({
      where: {
        staffId_venueId_permissionKey: {
          staffId: 'm1',
          venueId: 'v2',
          permissionKey: 'team.licences.view',
        },
      },
      select: { id: true },
    })
  })

  it('refuses a restricted manager without the grant at that venue', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    permissionFindUnique.mockResolvedValue(null)
    await expect(canAccessAtVenue(MANAGER, 'v2', 'team.licences.view')).resolves.toBe(false)
  })

  it('fails closed for a restricted manager when no venue is supplied', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    await expect(canAccessAtVenue(MANAGER, null, 'team.licences.view')).resolves.toBe(false)
    expect(permissionFindUnique).not.toHaveBeenCalled()
  })

  it('refuses a missing session', async () => {
    await expect(canAccessAtVenue(null, 'v1', 'team.licences.view')).resolves.toBe(false)
  })
})

describe('canManageFtp', () => {
  it('allows an admin without a staff lookup', async () => {
    await expect(canManageFtp(ADMIN)).resolves.toBe(true)
    expect(staffFindUnique).not.toHaveBeenCalled()
  })

  it('allows an unrestricted manager', async () => {
    staffFindUnique.mockResolvedValue({ restricted: false })
    await expect(canManageFtp(MANAGER)).resolves.toBe(true)
    expect(staffFindUnique).toHaveBeenCalledWith({
      where: { id: 'm1' },
      select: { restricted: true },
    })
  })

  it('refuses a restricted manager even with other grants', async () => {
    staffFindUnique.mockResolvedValue({ restricted: true })
    await expect(canManageFtp(MANAGER)).resolves.toBe(false)
  })

  it('refuses a manager whose staff row cannot be resolved', async () => {
    staffFindUnique.mockResolvedValue(null)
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
    staffFindUnique.mockResolvedValue({ restricted: true })
    const res = await guardFtpManage(MANAGER)
    expect(res?.status).toBe(403)
    expect(await res?.json()).toEqual({ error: 'Forbidden' })
  })

  it('returns a 403 without a session', async () => {
    expect((await guardFtpManage(null))?.status).toBe(403)
  })
})
