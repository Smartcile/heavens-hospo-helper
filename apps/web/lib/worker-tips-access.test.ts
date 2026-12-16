import { describe, expect, it } from 'vitest'
import {
  EMPTY_WORKER_TIPS_ACCESS,
  resolveWorkerTipsAccess,
  type WorkerTipsAccessInput,
} from './worker-tips-access'

const resolve = (input: Partial<WorkerTipsAccessInput>) =>
  resolveWorkerTipsAccess({ role: 'MANAGER', restricted: false, grants: [], ...input })

describe('resolveWorkerTipsAccess', () => {
  it('ADMIN passes everything without grants', () => {
    expect(resolve({ role: 'ADMIN', restricted: true, grants: [] })).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: true,
    })
  })

  it('an unrestricted MANAGER keeps legacy full access', () => {
    expect(resolve({ role: 'MANAGER', restricted: false, grants: [] })).toEqual({
      allowed: true,
      canApprove: true,
      canIssue: true,
    })
  })

  it('a restricted MANAGER with view only can look but not act', () => {
    expect(resolve({ restricted: true, grants: ['performance.tips.view'] })).toEqual({
      allowed: true,
      canApprove: false,
      canIssue: false,
    })
  })

  it('approve and issue are independent grants', () => {
    expect(
      resolve({ restricted: true, grants: ['performance.tips.view', 'performance.tips.approve'] }),
    ).toEqual({ allowed: true, canApprove: true, canIssue: false })
    expect(
      resolve({ restricted: true, grants: ['performance.tips.view', 'performance.tips.issue'] }),
    ).toEqual({ allowed: true, canApprove: false, canIssue: true })
    expect(
      resolve({
        restricted: true,
        grants: ['performance.tips.view', 'performance.tips.approve', 'performance.tips.issue'],
      }),
    ).toEqual({ allowed: true, canApprove: true, canIssue: true })
  })

  it('action grants without view infer nothing here', () => {
    expect(
      resolve({ restricted: true, grants: ['performance.tips.approve', 'performance.tips.issue'] }),
    ).toEqual({ allowed: false, canApprove: false, canIssue: false })
  })

  it('a restricted MANAGER with no grants gets nothing', () => {
    expect(resolve({ restricted: true, grants: [] })).toEqual(EMPTY_WORKER_TIPS_ACCESS)
  })

  it('floor STAFF never see tip values, even with grants', () => {
    expect(
      resolve({
        role: 'STAFF',
        restricted: false,
        grants: ['performance.tips.view', 'performance.tips.approve', 'performance.tips.issue'],
      }),
    ).toEqual(EMPTY_WORKER_TIPS_ACCESS)
  })

  it('a signed-out session gets nothing', () => {
    expect(resolve({ role: null })).toEqual(EMPTY_WORKER_TIPS_ACCESS)
    expect(resolve({ role: undefined })).toEqual(EMPTY_WORKER_TIPS_ACCESS)
  })
})
