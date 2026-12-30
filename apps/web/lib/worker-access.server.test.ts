import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({
  prisma: { staff: { findUnique: vi.fn() } },
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))

import {
  resolveWorkerAccessForSession,
  resolveWorkerAccessForStaff,
  workerPageAllowed,
  workerProfileAllows,
} from './worker-access.server'
import { allWorkerPermissionKeys } from './worker-permissions/registry'

function session(): WorkerSession {
  return {
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    expiresAt: Date.now() + 60_000,
  }
}

function staffRow(over: Record<string, unknown> = {}) {
  return {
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
})

describe('resolveWorkerAccessForSession', () => {
  it('returns empty access for a missing session or staff row', async () => {
    expect((await resolveWorkerAccessForSession(null)).allowedKeys).toEqual([])
    mocks.prisma.staff.findUnique.mockResolvedValue(null)
    expect((await resolveWorkerAccessForSession(session())).allowedKeys).toEqual([])
  })

  it('denies everything when no Worker Profile is assigned (no legacy default)', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(staffRow())
    const access = await resolveWorkerAccessForSession(session())
    expect(access.allowedKeys).toEqual([])
    expect(access.isDefault).toBe(false)
    expect(access.profileName).toBeNull()
  })

  it('grants exactly the assigned profile keys regardless of Staff.workProfile', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        workProfile: 'ADMIN_ONLY',
        workerProfileAssignments: [
          profileAssignment('TASKS ONLY', ['worker.tasks.view', 'worker.tasks.author']),
        ],
      }),
    )
    const access = await resolveWorkerAccessForSession(session())
    expect(access.allowedKeys).toEqual(['worker.tasks.view', 'worker.tasks.author'])
    expect(access.profileName).toBe('TASKS ONLY')
    expect(access.isDefault).toBe(false)
    expect(access.isAdminOverride).toBe(false)
  })

  it('a profile can grant every registry key including manager-only screens', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        workerProfileAssignments: [profileAssignment('FULL ACCESS', allWorkerPermissionKeys())],
      }),
    )
    const access = await resolveWorkerAccessForSession(session())
    expect(access.allowedKeys).toEqual(allWorkerPermissionKeys())
  })

  it('fails closed when the assigned profile is missing, deleted or inactive', async () => {
    for (const profile of [
      { id: 'p1', name: 'GONE', isActive: true, deletedAt: new Date(), permissions: [] },
      { id: 'p1', name: 'INACTIVE', isActive: false, deletedAt: null, permissions: [] },
      null,
    ]) {
      mocks.prisma.staff.findUnique.mockResolvedValue(
        staffRow({ workerProfileAssignments: [{ profile }] }),
      )
      const access = await resolveWorkerAccessForSession(session())
      expect(access.allowedKeys).toEqual([])
    }
  })

  it('fails closed for an inactive or deleted staff row', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        isActive: false,
        workerProfileAssignments: [profileAssignment('TASKS', ['worker.tasks.view'])],
      }),
    )
    expect((await resolveWorkerAccessForSession(session())).allowedKeys).toEqual([])
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        deletedAt: new Date(),
        workerProfileAssignments: [profileAssignment('TASKS', ['worker.tasks.view'])],
      }),
    )
    expect((await resolveWorkerAccessForSession(session())).allowedKeys).toEqual([])
  })
})

describe('resolveWorkerAccessForStaff', () => {
  it('resolves the live profile at the passed staff + venue', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({
        workerProfileAssignments: [
          profileAssignment('FULL ACCESS', ['worker.team.view', 'worker.team.contacts', 'worker.team.call']),
        ],
      }),
    )
    const access = await resolveWorkerAccessForStaff('s1', 'v2')
    expect(mocks.prisma.staff.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1' },
        select: expect.objectContaining({
          workerProfileAssignments: expect.objectContaining({
            where: { venueId: 'v2', deletedAt: null },
          }),
        }),
      }),
    )
    expect(access.allowedKeys).toEqual(['worker.team.view', 'worker.team.contacts', 'worker.team.call'])
    expect(access.profileName).toBe('FULL ACCESS')
  })

  it('fails closed for missing ids, missing staff or dead profiles', async () => {
    expect((await resolveWorkerAccessForStaff('', 'v1')).allowedKeys).toEqual([])
    expect((await resolveWorkerAccessForStaff('s1', '')).allowedKeys).toEqual([])
    mocks.prisma.staff.findUnique.mockResolvedValue(null)
    expect((await resolveWorkerAccessForStaff('s1', 'v1')).allowedKeys).toEqual([])
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({ isActive: false, workerProfileAssignments: [profileAssignment('X', ['worker.tasks.view'])] }),
    )
    expect((await resolveWorkerAccessForStaff('s1', 'v1')).allowedKeys).toEqual([])
  })
})

describe('workerProfileAllows / workerPageAllowed', () => {
  it('checks the resolved profile key set', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue(
      staffRow({ workerProfileAssignments: [profileAssignment('TASKS', ['worker.tasks.view'])] }),
    )
    expect(await workerProfileAllows(session(), 'worker.tasks.view')).toBe(true)
    expect(await workerProfileAllows(session(), 'worker.kitchen.view')).toBe(false)
    expect(await workerPageAllowed(session(), 'worker.kitchen.view')).toBe(false)
    expect(await workerPageAllowed(null, 'worker.tasks.view')).toBe(false)
  })
})
