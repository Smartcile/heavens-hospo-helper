import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const { resolveWorkerAccessForSession } = vi.hoisted(() => ({
  resolveWorkerAccessForSession: vi.fn(),
}))
vi.mock('@/lib/worker-access.server', () => ({ resolveWorkerAccessForSession }))

import { workerTipsAccess } from './worker-tips-access.server'

function session(): WorkerSession {
  return {
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'SAM',
    expiresAt: 0,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveWorkerAccessForSession.mockResolvedValue({
    allowedKeys: ['worker.tips.view', 'worker.tips.approve', 'worker.tips.issue'],
    profileName: 'TIPS',
    isDefault: false,
    isAdminOverride: false,
  })
})

describe('workerTipsAccess', () => {
  it('resolves capabilities from the assigned profile keys', async () => {
    expect(await workerTipsAccess(session())).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: true,
    })
  })

  it('honours a view-only or partial profile', async () => {
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: ['worker.tips.view', 'worker.tips.approve'],
      profileName: 'TIPS + APPROVE',
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerTipsAccess(session())).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: false,
    })
  })

  it('denies with no profile keys and no session', async () => {
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: [],
      profileName: null,
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerTipsAccess(session())).toEqual({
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
})
