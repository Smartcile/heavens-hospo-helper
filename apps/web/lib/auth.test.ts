import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, compare } = vi.hoisted(() => ({
  prisma: { staff: { findFirst: vi.fn() } },
  compare: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: { compare } }))

import { authOptions } from '@/lib/auth'

type Authorize = (credentials: { email?: string; password?: string }) => Promise<Record<string, unknown> | null>

const provider = authOptions.providers[0] as unknown as {
  authorize?: Authorize
  options?: { authorize?: Authorize }
}
const authorize = (provider.options?.authorize ?? provider.authorize) as Authorize

function assignment(
  venueId: string,
  permissionKeys: string[],
  overrides: {
    deletedAt?: Date | null
    role?: { deletedAt?: Date | null; isActive?: boolean }
    venue?: { isDemo?: boolean; isActive?: boolean }
  } = {},
) {
  return {
    venueId,
    deletedAt: overrides.deletedAt ?? null,
    venue: overrides.venue ?? { isDemo: false, isActive: true },
    role: {
      deletedAt: overrides.role?.deletedAt ?? null,
      isActive: overrides.role?.isActive ?? true,
      permissions: permissionKeys.map((permissionKey) => ({ permissionKey })),
    },
  }
}

function staffRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    firstName: 'ADA',
    lastName: 'ADMIN',
    email: 'ada@example.com',
    password: 'hashed-password',
    venueId: 'v1',
    defaultVenueId: null,
    venue: { isDemo: false, isActive: true },
    accessRoles: [assignment('v1', ['team.staff.view'])],
    ...overrides,
  }
}

function credentials(overrides: Record<string, unknown> = {}) {
  return { email: 'ADA@example.com ', password: 'supersecret', ...overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  compare.mockResolvedValue(true)
  prisma.staff.findFirst.mockResolvedValue(staffRow())
})

describe('admin auth authorize (#631)', () => {
  it('logs in an active staff member with a live Access Role and carries no Software Role', async () => {
    const user = await authorize(credentials())
    expect(user).toMatchObject({
      id: 's1',
      venueId: 'v1',
      availableVenueIds: ['v1'],
      hasAdminAccess: true,
      systemAccess: false,
    })
    expect(user).not.toHaveProperty('role')
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'ada@example.com',
          deletedAt: null,
          isActive: true,
          accessRoles: expect.objectContaining({
            some: expect.objectContaining({
              deletedAt: null,
              role: expect.objectContaining({ deletedAt: null, isActive: true }),
              venue: { deletedAt: null },
            }),
          }),
        }),
        include: expect.objectContaining({
          accessRoles: expect.objectContaining({
            where: expect.objectContaining({
              deletedAt: null,
              role: expect.objectContaining({ deletedAt: null, isActive: true }),
              venue: { deletedAt: null },
            }),
          }),
        }),
      }),
    )
  })

  it('denies a worker-only account (no live Access Role) even with a password', async () => {
    prisma.staff.findFirst.mockResolvedValue(null)
    expect(await authorize(credentials())).toBeNull()
  })

  it('denies a wrong password', async () => {
    compare.mockResolvedValue(false)
    expect(await authorize(credentials())).toBeNull()
  })

  it('requires email and password', async () => {
    expect(await authorize({ email: '', password: 'x' })).toBeNull()
    expect(await authorize({ email: 'ada@example.com', password: '' })).toBeNull()
    expect(prisma.staff.findFirst).not.toHaveBeenCalled()
  })

  it('lists roles at both venues and derives systemAccess from settings.system.manage', async () => {
    prisma.staff.findFirst.mockResolvedValue(
      staffRow({
        venueId: 'v2',
        accessRoles: [
          assignment('v1', ['team.staff.view']),
          assignment('v2', ['settings.system.manage']),
        ],
      }),
    )
    const user = await authorize(credentials())
    expect(user?.availableVenueIds).toEqual(['v2', 'v1'])
    expect(user?.venueId).toBe('v2')
    expect(user?.systemAccess).toBe(true)
  })

  it('keeps other venues but drops a disabled non-demo venue role and returns null when none remain', async () => {
    prisma.staff.findFirst.mockResolvedValue(
      staffRow({
        accessRoles: [
          assignment('v1', ['team.staff.view'], { venue: { isDemo: false, isActive: false } }),
          assignment('v2', ['team.staff.view']),
        ],
      }),
    )
    const user = await authorize(credentials())
    expect(user?.availableVenueIds).toEqual(['v2'])

    prisma.staff.findFirst.mockResolvedValue(
      staffRow({
        accessRoles: [
          assignment('v1', ['team.staff.view'], { venue: { isDemo: false, isActive: false } }),
        ],
      }),
    )
    expect(await authorize(credentials())).toBeNull()
  })

  it('only keeps a disabled demo venue for a role carrying settings.system.manage', async () => {
    prisma.staff.findFirst.mockResolvedValue(
      staffRow({
        accessRoles: [
          assignment('v1', ['team.staff.view'], { venue: { isDemo: true, isActive: false } }),
        ],
      }),
    )
    expect(await authorize(credentials())).toBeNull()

    prisma.staff.findFirst.mockResolvedValue(
      staffRow({
        accessRoles: [
          assignment('v1', ['settings.system.manage'], { venue: { isDemo: true, isActive: false } }),
        ],
      }),
    )
    const user = await authorize(credentials())
    expect(user?.availableVenueIds).toEqual(['v1'])
    expect(user?.systemAccess).toBe(true)
  })

  it('treats a staff row with no live Access Role assignments as worker-only (query filters deleted/disabled roles)', async () => {
    prisma.staff.findFirst.mockResolvedValue(staffRow({ accessRoles: [] }))
    expect(await authorize(credentials())).toBeNull()
  })
})
