import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({
  prisma: { staff: { findUnique: vi.fn() } },
  effectiveGrants: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({ effectiveGrants: mocks.effectiveGrants }))

import {
  resolveWorkerAccessForSession,
  workerPageAllowed,
  workerProfileAllows,
} from './worker-access.server'
import { allWorkerPermissionKeys } from './worker-permissions/registry'

function session(role: WorkerSession['role'] = 'STAFF'): WorkerSession {
  return {
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    role,
    expiresAt: Date.now() + 60_000,
  }
}

function staffRow(over: Record<string, unknown> = {}) {
  return {
    role: 'STAFF',
    restricted: false,
    workProfile: 'OPERATIONAL',
    deletedAt: null,
    isActive: true,
    workerProfileAssignments: [],
    ...over,
  }
}

function profileAssignment(name: string, permissionKeys: string[]) {
  return {
    profile: {
      id: 'p1',
      name,
      isActive: true,
      deletedAt: null,
      permissions: permissionKeys.map((permissionKey) => ({ permissionKey })),
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
})

describe('resolveWorkerAccessForSession', () => {
  it('returns empty access for a missing session or staff row', async () => {
    expect((await resolveWorkerAccessForSession(null)).allowedKeys).toEqual([])
    mocks.prisma.staff.findUnique.mockResolvedValue(null)
    expect((await resolveWorkerAccessForSession(session())).allowedKeys).toEqual([])
  })

  it('ADMIN gets all keys without a profile', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(staffRow({ role: 'ADMIN' }))
    const access = await resolveWorkerAccessForSession(session('ADMIN'))
    expect(access.allowedKeys).toEqual(allWorkerPermissionKeys())
    expect(access.isAdminOverride).toBe(true)
    expect(mocks.effectiveGrants).not.toHaveBeenCalled()
  })

  it('unrestricted MANAGER is an override even when a profile is assigned', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        role: 'MANAGER',
        workerProfileAssignments: [profileAssignment('TASKS ONLY', ['worker.tasks.view'])],
      }),
    )
    const access = await resolveWorkerAccessForSession(session('MANAGER'))
    expect(access.allowedKeys).toEqual(allWorkerPermissionKeys())
    expect(access.isAdminOverride).toBe(true)
  })

  it('floor STAFF with no assignment keep legacy default (isDefault true)', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(staffRow())
    const access = await resolveWorkerAccessForSession(session())
    expect(access.isDefault).toBe(true)
    expect(access.allowedKeys).toContain('worker.tasks.view')
    expect(access.allowedKeys).not.toContain('worker.tips.view')
  })

  it('floor STAFF with an assigned profile are narrowed by its keys', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        workerProfileAssignments: [profileAssignment('TASKS ONLY', ['worker.tasks.view', 'worker.tasks.author'])],
      }),
    )
    const access = await resolveWorkerAccessForSession(session())
    expect(access.allowedKeys).toEqual(['worker.tasks.view', 'worker.tasks.author'])
    expect(access.profileName).toBe('TASKS ONLY')
    expect(access.isDefault).toBe(false)
  })

  it('restricted MANAGER combines effective grants and the assigned profile', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['performance.tips.view'],
    })
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        role: 'MANAGER',
        workerProfileAssignments: [
          profileAssignment('TIPS + TASKS', [
            'worker.tips.view',
            'worker.tips.approve',
            'worker.tasks.view',
          ]),
        ],
      }),
    )
    const access = await resolveWorkerAccessForSession(session('MANAGER'))
    // approve is in the profile but not the grant baseline; only tasks + view survive.
    expect(access.allowedKeys).toEqual(['worker.tasks.view', 'worker.tips.view'])
    expect(access.isAdminOverride).toBe(false)
  })

  it('ADMIN_ONLY work profiles get no worker keys', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(staffRow({ role: 'ADMIN', workProfile: 'ADMIN_ONLY' }))
    const access = await resolveWorkerAccessForSession(session('ADMIN'))
    expect(access.allowedKeys).toEqual([])
    expect(access.isAdminOverride).toBe(false)
  })

  it('fails closed when the assigned profile is missing or deleted', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        workerProfileAssignments: [
          {
            profile: {
              id: 'p1',
              name: 'GONE',
              isActive: true,
              deletedAt: new Date(),
              permissions: [{ permissionKey: 'worker.tasks.view' }],
            },
          },
        ],
      }),
    )
    const access = await resolveWorkerAccessForSession(session())
    expect(access.allowedKeys).toEqual([])
  })
})

describe('workerProfileAllows / workerPageAllowed', () => {
  it('checks the resolved key set', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({ workerProfileAssignments: [profileAssignment('TASKS', ['worker.tasks.view'])] }),
    )
    expect(await workerProfileAllows(session(), 'worker.tasks.view')).toBe(true)
    expect(await workerProfileAllows(session(), 'worker.kitchen.view')).toBe(false)
    expect(await workerPageAllowed(session(), 'worker.kitchen.view')).toBe(false)
    expect(await workerPageAllowed(null, 'worker.tasks.view')).toBe(false)
  })
})
