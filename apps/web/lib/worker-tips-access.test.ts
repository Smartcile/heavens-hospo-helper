import { describe, expect, it } from 'vitest'
import { EMPTY_WORKER_TIPS_ACCESS, resolveWorkerTipsAccess } from './worker-tips-access'

describe('resolveWorkerTipsAccess', () => {
  it('requires worker.tips.view to open the tips desk', () => {
    expect(resolveWorkerTipsAccess([])).toEqual(EMPTY_WORKER_TIPS_ACCESS)
    expect(resolveWorkerTipsAccess(['worker.tips.approve', 'worker.tips.issue'])).toEqual(
      EMPTY_WORKER_TIPS_ACCESS,
    )
  })

  it('grants approve / issue independently from the profile keys', () => {
    expect(resolveWorkerTipsAccess(['worker.tips.view'])).toEqual({
      allowed: true,
      canApprove: false,
      canIssue: false,
    })
    expect(
      resolveWorkerTipsAccess(['worker.tips.view', 'worker.tips.approve']),
    ).toEqual({ allowed: true, canApprove: true, canIssue: false })
    expect(
      resolveWorkerTipsAccess(['worker.tips.view', 'worker.tips.issue']),
    ).toEqual({ allowed: true, canApprove: false, canIssue: true })
    expect(
      resolveWorkerTipsAccess([
        'worker.tips.view',
        'worker.tips.approve',
        'worker.tips.issue',
      ]),
    ).toEqual({ allowed: true, canApprove: true, canIssue: true })
  })
})
