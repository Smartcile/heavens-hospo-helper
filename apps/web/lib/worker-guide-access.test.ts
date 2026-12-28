import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({ workerProfileAllows: vi.fn() }))
vi.mock('@/lib/worker-access.server', () => ({ workerProfileAllows: mocks.workerProfileAllows }))

import {
  workerGuideAccess,
  workerMayAssignTraining,
  workerMayViewAllTraining,
} from './worker-guide-access'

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
  mocks.workerProfileAllows.mockResolvedValue(true)
})

describe('worker guide access (profile-only)', () => {
  it('grants authoring/publishing only when worker.guides.author is in the profile', async () => {
    expect(await workerGuideAccess(session())).toEqual({ canEdit: true, canPublish: true })
    expect(await workerMayAssignTraining(session())).toBe(true)
    expect(mocks.workerProfileAllows).toHaveBeenCalledWith(session(), 'worker.guides.author')

    mocks.workerProfileAllows.mockResolvedValue(false)
    expect(await workerGuideAccess(session())).toEqual({ canEdit: false, canPublish: false })
    expect(await workerMayAssignTraining(session())).toBe(false)
  })

  it('viewing all training follows worker.guides.view', async () => {
    expect(await workerMayViewAllTraining(session())).toBe(true)
    mocks.workerProfileAllows.mockResolvedValue(false)
    expect(await workerMayViewAllTraining(session())).toBe(false)
    expect(await workerGuideAccess(null)).toEqual({ canEdit: false, canPublish: false })
  })
})
