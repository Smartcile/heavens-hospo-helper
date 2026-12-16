import { describe, expect, it } from 'vitest'
import { resolveWorkerNoticeAccess } from './worker-notice-access'

const NONE = { canView: false, canPost: false, canDelete: false }
const ALL = { canView: true, canPost: true, canDelete: true }

describe('resolveWorkerNoticeAccess', () => {
  it('lets an admin through without grants', () => {
    expect(resolveWorkerNoticeAccess('ADMIN', true, [])).toEqual(ALL)
    expect(resolveWorkerNoticeAccess('ADMIN', false, [])).toEqual(ALL)
  })

  it('lets an unrestricted manager through without grants (legacy access)', () => {
    expect(resolveWorkerNoticeAccess('MANAGER', false, [])).toEqual(ALL)
  })

  it('denies a restricted manager with no grants', () => {
    expect(resolveWorkerNoticeAccess('MANAGER', true, [])).toEqual(NONE)
  })

  it('gives a restricted manager exactly the granted actions', () => {
    expect(resolveWorkerNoticeAccess('MANAGER', true, ['notices.notices.view'])).toEqual({
      ...NONE,
      canView: true,
    })
    expect(resolveWorkerNoticeAccess('MANAGER', true, ['notices.notices.post'])).toEqual({
      ...NONE,
      canPost: true,
    })
    expect(
      resolveWorkerNoticeAccess('MANAGER', true, ['notices.notices.post', 'notices.notices.delete']),
    ).toEqual({ ...NONE, canPost: true, canDelete: true })
  })

  it('gives floor staff exactly the granted actions', () => {
    expect(resolveWorkerNoticeAccess('STAFF', false, ['notices.notices.post'])).toEqual({
      ...NONE,
      canPost: true,
    })
    expect(resolveWorkerNoticeAccess('STAFF', false, ['notices.notices.delete'])).toEqual({
      ...NONE,
      canDelete: true,
    })
    expect(resolveWorkerNoticeAccess('STAFF', true, ['notices.notices.view'])).toEqual({
      ...NONE,
      canView: true,
    })
  })

  it('denies floor staff with no grants', () => {
    expect(resolveWorkerNoticeAccess('STAFF', false, [])).toEqual(NONE)
    expect(resolveWorkerNoticeAccess('STAFF', true, [])).toEqual(NONE)
  })

  it('denies a missing or unknown role', () => {
    expect(resolveWorkerNoticeAccess(null, false, ['notices.notices.post'])).toEqual(NONE)
    expect(resolveWorkerNoticeAccess('OWNER', false, ['notices.notices.post'])).toEqual(NONE)
  })

  it('ignores unrelated grants', () => {
    expect(resolveWorkerNoticeAccess('STAFF', false, ['events.events.create'])).toEqual(NONE)
  })
})
