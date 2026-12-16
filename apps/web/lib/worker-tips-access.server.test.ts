import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const { effectiveGrants, resolveWorkerAccessForSession } = vi.hoisted(() => ({
  effectiveGrants: vi.fn(),
  resolveWorkerAccessForSession: vi.fn(),
}))
vi.mock('@/lib/permissions', () => ({ effectiveGrants }))
vi.mock('@/lib/worker-access.server', () => ({ resolveWorkerAccessForSession }))

import { workerTipsAccess } from './worker-tips-access.server'

function session(role: WorkerSession['role']): WorkerSession {
  return {
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'SAM',
    role,
    expiresAt: 0,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
  resolveWorkerAccessForSession.mockResolvedValue({
    allowedKeys: ['worker.tips.view', 'worker.tips.approve', 'worker.tips.issue'],
    profileName: null,
    isDefault: true,
    isAdminOverride: false,
  })
})

describe('workerTipsAccess', () => {
  it('lets an unrestricted manager see and act on tips', async () => {
    expect(await workerTipsAccess(session('MANAGER'))).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: true,
    })
  })

  it('honours role-derived effective grants for a custom-role manager (#451)', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['calendar.calendar.view', 'performance.tips.view'],
    })
    expect(await workerTipsAccess(session('MANAGER'))).toEqual({
      allowed: true,
      canApprove: false,
      canIssue: false,
    })
    expect(effectiveGrants).toHaveBeenCalledWith('s1', 'v1')
  })

  it('denies floor staff and signed-out sessions', async () => {
    expect(await workerTipsAccess(session('STAFF'))).toEqual({
      allowed: false,
      canApprove: false,
      canIssue: false,
    })
    expect(await workerTipsAccess(null)).toEqual({
      allowed: false,
      canApprove: false,
      canIssue: false,
    })
  })

  it('intersects the restricted manager capabilities with the worker profile (#450)', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['performance.tips.view', 'performance.tips.approve', 'performance.tips.issue'],
    })
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: ['worker.tips.view', 'worker.tips.approve'],
      profileName: 'TIPS + APPROVE',
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerTipsAccess(session('MANAGER'))).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: false,
    })
  })
})
