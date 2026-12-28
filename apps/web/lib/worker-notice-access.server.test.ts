import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const { resolveWorkerAccessForSession } = vi.hoisted(() => ({
  resolveWorkerAccessForSession: vi.fn(),
}))
vi.mock('@/lib/worker-access.server', () => ({ resolveWorkerAccessForSession }))

import { workerNoticeAccess } from './worker-notice-access.server'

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
    allowedKeys: ['worker.notices.view', 'worker.notices.manage'],
    profileName: 'NOTICES',
    isDefault: false,
    isAdminOverride: false,
  })
})

describe('workerNoticeAccess', () => {
  it('resolves notice capabilities from the assigned worker profile', async () => {
    expect(await workerNoticeAccess(session())).toEqual({
      canView: true,
      canPost: true,
      canDelete: true,
    })
  })

  it('read-only profile cannot manage notices', async () => {
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: ['worker.notices.view'],
      profileName: 'READ ONLY',
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerNoticeAccess(session())).toEqual({
      canView: true,
      canPost: false,
      canDelete: false,
    })
  })

  it('denies a missing session and a session with no profile keys', async () => {
    expect(await workerNoticeAccess(null)).toEqual({
      canView: false,
      canPost: false,
      canDelete: false,
    })
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: [],
      profileName: null,
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerNoticeAccess(session())).toEqual({
      canView: false,
      canPost: false,
      canDelete: false,
    })
  })
})
