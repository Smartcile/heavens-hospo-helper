import { describe, expect, it } from 'vitest'
import {
  canViewNoticeResponses,
  isNoticeResponseVisibilityInput,
  parseNoticeResponseVisibility,
  type NoticeResponseVisibility,
} from './notice-visibility'

const allOff: NoticeResponseVisibility = {
  noticeAcks: { ADMIN: false, MANAGER: false, STAFF: false },
  staffEventRsvps: { ADMIN: false, MANAGER: false, STAFF: false },
}

describe('parseNoticeResponseVisibility', () => {
  it('resolves null (never saved) to the defaults', () => {
    expect(parseNoticeResponseVisibility(null)).toEqual({
      noticeAcks: { ADMIN: true, MANAGER: true, STAFF: false },
      staffEventRsvps: { ADMIN: true, MANAGER: true, STAFF: false },
    })
  })

  it('keeps defaults for a partial value and applies supplied booleans', () => {
    const parsed = parseNoticeResponseVisibility({ noticeAcks: { MANAGER: false, STAFF: true } })
    expect(parsed.noticeAcks).toEqual({ ADMIN: true, MANAGER: false, STAFF: true })
    expect(parsed.staffEventRsvps).toEqual({ ADMIN: true, MANAGER: true, STAFF: false })
  })

  it('keeps the two response kinds independent', () => {
    const parsed = parseNoticeResponseVisibility({ staffEventRsvps: { STAFF: true, MANAGER: false } })
    expect(parsed.staffEventRsvps).toEqual({ ADMIN: true, MANAGER: false, STAFF: true })
    expect(parsed.noticeAcks).toEqual({ ADMIN: true, MANAGER: true, STAFF: false })
  })

  it('drops unknown keys, unknown roles and non-boolean values', () => {
    const parsed = parseNoticeResponseVisibility({
      somethingElse: { STAFF: true },
      noticeAcks: { ADMIN: 'yes', MANAGER: 0, STAFF: true, OWNER: true },
    })
    expect(parsed.noticeAcks).toEqual({ ADMIN: true, MANAGER: true, STAFF: true })
    expect(parsed).not.toHaveProperty('somethingElse')
  })

  it('forces ADMIN on even when stored / submitted as false', () => {
    const parsed = parseNoticeResponseVisibility(allOff)
    expect(parsed.noticeAcks.ADMIN).toBe(true)
    expect(parsed.staffEventRsvps.ADMIN).toBe(true)
  })

  it('ignores an array or a primitive', () => {
    expect(parseNoticeResponseVisibility([]).noticeAcks.STAFF).toBe(false)
    expect(parseNoticeResponseVisibility('nope').noticeAcks.MANAGER).toBe(true)
  })
})

describe('isNoticeResponseVisibilityInput', () => {
  it('accepts either response kind as a record', () => {
    expect(isNoticeResponseVisibilityInput({ noticeAcks: {} })).toBe(true)
    expect(isNoticeResponseVisibilityInput({ staffEventRsvps: { STAFF: true } })).toBe(true)
  })

  it('rejects a sparse or unknown body', () => {
    expect(isNoticeResponseVisibilityInput({})).toBe(false)
    expect(isNoticeResponseVisibilityInput({ venueId: 'v1' })).toBe(false)
    expect(isNoticeResponseVisibilityInput({ somethingElse: true })).toBe(false)
    expect(isNoticeResponseVisibilityInput({ noticeAcks: true })).toBe(false)
    expect(isNoticeResponseVisibilityInput(null)).toBe(false)
  })
})

describe('canViewNoticeResponses', () => {
  it('always allows ADMIN, regardless of the setting', () => {
    expect(canViewNoticeResponses('ADMIN', 'NOTICE_ACKS', allOff)).toBe(true)
    expect(canViewNoticeResponses('ADMIN', 'STAFF_EVENT_RSVPS', allOff)).toBe(true)
  })

  it('defaults MANAGER on and STAFF off', () => {
    expect(canViewNoticeResponses('MANAGER', 'NOTICE_ACKS', null)).toBe(true)
    expect(canViewNoticeResponses('STAFF', 'NOTICE_ACKS', null)).toBe(false)
  })

  it('honours a per-kind, per-role manager toggle', () => {
    const settings = { noticeAcks: { MANAGER: false }, staffEventRsvps: { MANAGER: true } }
    expect(canViewNoticeResponses('MANAGER', 'NOTICE_ACKS', settings)).toBe(false)
    expect(canViewNoticeResponses('MANAGER', 'STAFF_EVENT_RSVPS', settings)).toBe(true)
  })

  it('lets STAFF see responses when the role is switched on', () => {
    const settings = { noticeAcks: { STAFF: true }, staffEventRsvps: { STAFF: true } }
    expect(canViewNoticeResponses('STAFF', 'NOTICE_ACKS', settings)).toBe(true)
    expect(canViewNoticeResponses('STAFF', 'STAFF_EVENT_RSVPS', settings)).toBe(true)
  })

  it('denies an unknown or missing role', () => {
    expect(canViewNoticeResponses(null, 'NOTICE_ACKS', null)).toBe(false)
    expect(canViewNoticeResponses('OWNER', 'NOTICE_ACKS', { noticeAcks: { STAFF: true } })).toBe(false)
  })
})
