import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    staffPermission: { findFirst: vi.fn() },
    staffAccessRole: { findFirst: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { canViewHiddenPay, hasHiddenPayGrant } from './pay-visibility.server'

beforeEach(() => {
  vi.clearAllMocks()
  prisma.staffPermission.findFirst.mockResolvedValue(null)
  prisma.staffAccessRole.findFirst.mockResolvedValue(null)
})

describe('hidden pay grant helper (#453)', () => {
  it('checks an explicit StaffPermission row at the venue (ignoring unrestricted bypass)', async () => {
    prisma.staffPermission.findFirst.mockResolvedValue({ id: 'perm1' })
    await expect(hasHiddenPayGrant('m1', 'v1')).resolves.toBe(true)
    expect(prisma.staffPermission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          staffId: 'm1',
          venueId: 'v1',
          permissionKey: 'team.payroll.viewhidden',
          deletedAt: null,
        },
      }),
    )
  })

  it('also honours a live custom access role carrying the key', async () => {
    prisma.staffAccessRole.findFirst.mockResolvedValue({ id: 'assign1' })
    await expect(hasHiddenPayGrant('m1', 'v1')).resolves.toBe(true)
    expect(prisma.staffAccessRole.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffId: 'm1',
          venueId: 'v1',
          deletedAt: null,
          role: expect.objectContaining({
            deletedAt: null,
            isActive: true,
            permissions: { some: { permissionKey: 'team.payroll.viewhidden' } },
          }),
        }),
      }),
    )
  })

  it('returns false without any explicit row or role key', async () => {
    await expect(hasHiddenPayGrant('m1', 'v1')).resolves.toBe(false)
  })

  it('fails closed without a venue', async () => {
    await expect(hasHiddenPayGrant('m1', null)).resolves.toBe(false)
    expect(prisma.staffPermission.findFirst).not.toHaveBeenCalled()
  })
})

describe('canViewHiddenPay', () => {
  const admin = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }
  const manager = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
  const staff = { user: { id: 's1', role: 'STAFF', venueId: 'v1', availableVenueIds: ['v1'] } }

  it('always allows ADMIN without querying grants', async () => {
    await expect(canViewHiddenPay(admin as never, 'v1')).resolves.toBe(true)
    expect(prisma.staffPermission.findFirst).not.toHaveBeenCalled()
  })

  it('requires an explicit grant for a MANAGER even when unrestricted', async () => {
    await expect(canViewHiddenPay(manager as never, 'v1')).resolves.toBe(false)
    prisma.staffPermission.findFirst.mockResolvedValue({ id: 'perm1' })
    await expect(canViewHiddenPay(manager as never, 'v1')).resolves.toBe(true)
  })

  it('never allows floor STAFF or a missing session', async () => {
    await expect(canViewHiddenPay(staff as never, 'v1')).resolves.toBe(false)
    await expect(canViewHiddenPay(null, 'v1')).resolves.toBe(false)
    await expect(canViewHiddenPay(manager as never, null)).resolves.toBe(false)
  })
})
