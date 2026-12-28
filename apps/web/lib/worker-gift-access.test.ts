import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({
  workerProfileAllows: vi.fn(),
}))

vi.mock('./worker-access.server', () => ({ workerProfileAllows: mocks.workerProfileAllows }))

import { workerMayIssueGiftCards, workerMayManageGiftCards } from './worker-gift-access'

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

describe('workerMayManageGiftCards / workerMayIssueGiftCards', () => {
  it('denies no session', async () => {
    expect(await workerMayManageGiftCards(null)).toBe(false)
    expect(await workerMayIssueGiftCards(null)).toBe(false)
  })

  it('grants exactly when the assigned profile includes worker.giftcards.issue', async () => {
    expect(await workerMayManageGiftCards(session())).toBe(true)
    expect(await workerMayIssueGiftCards(session())).toBe(true)
    expect(mocks.workerProfileAllows).toHaveBeenCalledWith(session(), 'worker.giftcards.issue')
  })

  it('denies when the profile lacks the key (no role override)', async () => {
    mocks.workerProfileAllows.mockResolvedValue(false)
    expect(await workerMayManageGiftCards(session())).toBe(false)
    expect(await workerMayIssueGiftCards(session())).toBe(false)
  })
})
