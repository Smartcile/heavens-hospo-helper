import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerSession } from '@hospo-ops/types'

const mocks = vi.hoisted(() => ({
  effectiveGrants: vi.fn(),
  workerProfileAllows: vi.fn(),
}))

vi.mock('./permissions', () => ({ effectiveGrants: mocks.effectiveGrants }))
vi.mock('./worker-access.server', () => ({ workerProfileAllows: mocks.workerProfileAllows }))

import { workerMayIssueGiftCards, workerMayManageGiftCards } from './worker-gift-access'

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
  mocks.effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
  mocks.workerProfileAllows.mockResolvedValue(true)
})

describe('workerMayManageGiftCards', () => {
  it('denies no session', async () => {
    expect(await workerMayManageGiftCards(null)).toBe(false)
  })

  it('always allows ADMIN without a grant lookup', async () => {
    expect(await workerMayManageGiftCards(session('ADMIN'))).toBe(true)
    expect(mocks.effectiveGrants).not.toHaveBeenCalled()
  })

  it('never allows floor STAFF to reset a card', async () => {
    expect(await workerMayManageGiftCards(session('STAFF'))).toBe(false)
  })

  it('keeps the legacy full access for an unrestricted MANAGER', async () => {
    mocks.effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
    expect(await workerMayManageGiftCards(session('MANAGER'))).toBe(true)
  })

  it('requires performance.giftcards.redeem for a restricted MANAGER', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['performance.giftcards.redeem'],
    })
    expect(await workerMayManageGiftCards(session('MANAGER'))).toBe(true)
  })

  it('denies a restricted MANAGER without the redeem grant (e.g. a custom role)', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['calendar.calendar.view'],
    })
    expect(await workerMayManageGiftCards(session('MANAGER'))).toBe(false)
  })
})

describe('workerMayIssueGiftCards', () => {
  it('allows ADMIN and an unrestricted MANAGER', async () => {
    expect(await workerMayIssueGiftCards(session('ADMIN'))).toBe(true)
    mocks.effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
    expect(await workerMayIssueGiftCards(session('MANAGER'))).toBe(true)
  })

  it('allows floor STAFF only with the issue grant', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: false,
      grants: ['performance.giftcards.issue'],
    })
    expect(await workerMayIssueGiftCards(session('STAFF'))).toBe(true)

    mocks.effectiveGrants.mockResolvedValue({ restricted: false, grants: [] })
    expect(await workerMayIssueGiftCards(session('STAFF'))).toBe(false)
  })

  it('requires the issue grant for a role-restricted MANAGER', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['calendar.calendar.view'],
    })
    expect(await workerMayIssueGiftCards(session('MANAGER'))).toBe(false)

    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['performance.giftcards.issue'],
    })
    expect(await workerMayIssueGiftCards(session('MANAGER'))).toBe(true)
  })

  it('narrows with the worker profile issue key (#450)', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      restricted: true,
      grants: ['performance.giftcards.issue'],
    })
    mocks.workerProfileAllows.mockResolvedValueOnce(false)
    expect(await workerMayIssueGiftCards(session('MANAGER'))).toBe(false)
    expect(mocks.workerProfileAllows).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's1' }),
      'worker.giftcards.issue',
    )
  })
})
