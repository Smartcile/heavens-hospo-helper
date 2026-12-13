import { describe, expect, it } from 'vitest'
import {
  SHARED_BOOKING_CONTACT_LABEL,
  SHARED_ROOM_EVENT_REDACTED_FIELDS,
  canAttachFeedToArea,
  isSharedRoom,
  redactSharedRoomEvent,
  sharedBookingContactLabel,
} from './room-sharing'

const OWNER_EVENT = {
  id: 'e1',
  feedId: 'feed-1',
  title: 'WEDDING',
  description: 'PRIVATE NOTES',
  location: 'BALLROOM',
  uid: 'uid-1',
  ivvyBookingId: 42,
  source: 'ICAL',
  startsAt: '2026-12-12T18:00:00.000Z',
  endsAt: '2026-12-12T22:00:00.000Z',
  allDay: false,
  pax: 80,
  areaId: 'a1',
  pdfPath: '/uploads/beo.pdf',
  pdfUrl: 'https://example.test/beo.pdf',
  staffing: [{ staffName: 'JANE' }],
  openShifts: [{ claims: [{ staffName: 'JANE' }] }],
  shifts: [{ staffName: 'JANE' }],
}

describe('shared-room event contract', () => {
  it('redacts feed identity, BEO links, staffing, open shifts and roster names', () => {
    const redacted = redactSharedRoomEvent(OWNER_EVENT, false)
    expect(redacted.title).toBe('WEDDING')
    expect(redacted.startsAt).toBe(OWNER_EVENT.startsAt)
    expect(redacted.pax).toBe(80)
    expect(redacted.sharedRoom).toBe(true)
    expect(redacted.feedId).toBeNull()
    for (const field of [
      'pdfPath',
      'pdfUrl',
      'staffing',
      'openShifts',
      'shifts',
      'description',
      'location',
      'uid',
      'ivvyBookingId',
    ]) {
      expect(redacted).not.toHaveProperty(field)
    }
    expect(SHARED_ROOM_EVENT_REDACTED_FIELDS).toContain('staffing')
  })

  it('leaves the owner payload untouched', () => {
    const same = redactSharedRoomEvent(OWNER_EVENT, true)
    expect(same).toBe(OWNER_EVENT)
    expect(same.staffing).toHaveLength(1)
  })
})

describe('shared booking contact contract', () => {
  it('masks the owner contact for a receiving venue even with bookings.view', () => {
    expect(
      sharedBookingContactLabel({ isOwner: false, canViewBookings: true }),
    ).toBe(SHARED_BOOKING_CONTACT_LABEL)
    expect(sharedBookingContactLabel({ isOwner: true, canViewBookings: false })).toBe(
      SHARED_BOOKING_CONTACT_LABEL,
    )
    expect(sharedBookingContactLabel({ isOwner: true, canViewBookings: true })).toBeNull()
  })
})

describe('shared room ownership', () => {
  it('detects a room the venue does not own', () => {
    expect(isSharedRoom('v1', 'v2')).toBe(true)
    expect(isSharedRoom('v1', 'v1')).toBe(false)
    expect(isSharedRoom('v1', null)).toBe(false)
  })

  it('only lets the owner attach a calendar feed to the room', () => {
    expect(canAttachFeedToArea('v1', 'v1')).toBe(true)
    expect(canAttachFeedToArea('v1', 'v2')).toBe(false)
  })
})
