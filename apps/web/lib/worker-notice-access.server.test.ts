import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const { effectiveGrants, resolveWorkerAccessForSession } = vi.hoisted(() => ({
  effectiveGrants: vi.fn(),
  resolveWorkerAccessForSession: vi.fn(),
}))
vi.mock('@/lib/permissions', () => ({ effectiveGrants }))
vi.mock('@/lib/worker-access.server', () => ({ resolveWorkerAccessForSession }))

import { workerNoticeAccess } from './worker-notice-access.server'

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
    allowedKeys: ['worker.notices.view', 'worker.notices.manage'],
    profileName: null,
    isDefault: true,
    isAdminOverride: false,
  })
})

describe('workerNoticeAccess', () => {
  it('lets an unrestricted manager manage notices', async () => {
    expect(await workerNoticeAccess(session('MANAGER'))).toEqual({
      canView: true,
      canPost: true,
      canDelete: true,
    })
  })

  it('honours role-derived effective grants for a custom-role manager (#451)', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['notices.notices.view'],
    })
    expect(await workerNoticeAccess(session('MANAGER'))).toEqual({
      canView: true,
      canPost: false,
      canDelete: false,
    })
  })

  it('keeps floor staff grant-gated and denies unknown roles', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: false,
      grants: ['notices.notices.post'],
    })
    expect(await workerNoticeAccess(session('STAFF'))).toEqual({
      canView: false,
      canPost: true,
      canDelete: false,
    })
    expect(await workerNoticeAccess(session('ADMIN'))).toEqual({
      canView: true,
      canPost: true,
      canDelete: true,
    })
  })

  it('narrows notice capabilities with the worker profile (#450)', async () => {
    effectiveGrants.mockResolvedValue({
      restricted: false,
      grants: ['notices.notices.view', 'notices.notices.post', 'notices.notices.delete'],
    })
    resolveWorkerAccessForSession.mockResolvedValue({
      allowedKeys: ['worker.notices.view'],
      profileName: 'READ ONLY',
      isDefault: false,
      isAdminOverride: false,
    })
    expect(await workerNoticeAccess(session('STAFF'))).toEqual({
      canView: true,
      canPost: false,
      canDelete: false,
    })
  })
})
