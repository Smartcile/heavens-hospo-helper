import { describe, expect, it } from 'vitest'
import { resolveWorkerNoticeAccessFromKeys } from './worker-notice-access'

describe('resolveWorkerNoticeAccessFromKeys', () => {
  it('grants view / manage actions from the profile keys', () => {
    expect(resolveWorkerNoticeAccessFromKeys([])).toEqual({
      canView: false,
      canPost: false,
      canDelete: false,
    })
    expect(resolveWorkerNoticeAccessFromKeys(['worker.notices.view'])).toEqual({
      canView: true,
      canPost: false,
      canDelete: false,
    })
    expect(
      resolveWorkerNoticeAccessFromKeys(['worker.notices.view', 'worker.notices.manage']),
    ).toEqual({ canView: true, canPost: true, canDelete: true })
  })

  it('ignores unrelated keys', () => {
    expect(resolveWorkerNoticeAccessFromKeys(['worker.tasks.view'])).toEqual({
      canView: false,
      canPost: false,
      canDelete: false,
    })
  })
})
