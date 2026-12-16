import { describe, expect, it } from 'vitest'
import {
  SHARED_AREA_EXPOSED_FIELDS,
  SHARED_BOOKING_CONTACT_LABEL,
  SHARED_ROOM_EVENT_REDACTED_FIELDS,
  canAttachFeedToArea,
  isSharedRoom,
  redactSharedRoomEvent,
  sharedAreaPayload,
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
    ]) {
      expect(redacted).not.toHaveProperty(field)
    }
    // #456: the iVvy booking id stays so the receiving venue's BEO button works.
    expect(redacted.ivvyBookingId).toBe(42)
    expect(SHARED_ROOM_EVENT_REDACTED_FIELDS).toContain('staffing')
    expect(SHARED_ROOM_EVENT_REDACTED_FIELDS).not.toContain('ivvyBookingId')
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

const OWNER_AREA = {
  id: 'a1',
  name: 'RESTAURANT',
  colour: '#111111',
  capacity: 120,
  floorPlanId: 'fp1',
  floorPlan: { id: 'fp1', slug: 'restaurant', name: 'RESTAURANT PLAN' },
  isActive: true,
  sortOrder: 2,
  notes: 'OWNER ONLY NOTE',
  ivvySpaceId: 42,
  venueId: 'v1',
  venue: { id: 'v1', name: 'OWNER VENUE' },
  venueLinks: [
    { venueId: 'v1', isOwner: true, venue: { id: 'v1', name: 'OWNER VENUE' } },
    { venueId: 'v2', isOwner: false, venue: { id: 'v2', name: 'RECEIVER A' } },
    { venueId: 'v3', isOwner: false, venue: { id: 'v3', name: 'RECEIVER B' } },
  ],
  components: [
    {
      componentArea: {
        id: 'c1',
        name: 'MAIN DINING',
        colour: '#222222',
        isActive: true,
        // Extra relation fields must never ride the relation through (#353).
        ivvySpaceId: 99,
        notes: 'COMPONENT INTERNAL',
      },
    },
  ],
  partOfCombinations: [
    { combinationArea: { id: 'p1', name: 'WHOLE VENUE', isActive: false } },
  ],
}

describe('shared-room room contract (#353)', () => {
  it('returns only the exposed fields to a receiving venue', () => {
    const received = sharedAreaPayload(OWNER_AREA, false)
    expect(Object.keys(received).sort()).toEqual([...SHARED_AREA_EXPOSED_FIELDS].sort())
    expect(received).toMatchObject({
      id: 'a1',
      name: 'RESTAURANT',
      colour: '#111111',
      capacity: 120,
      floorPlanId: 'fp1',
      isActive: true,
      ownerVenueId: 'v1',
      ownerVenueName: 'OWNER VENUE',
      isOwner: false,
    })
    expect(received.components).toEqual([
      { id: 'c1', name: 'MAIN DINING', colour: '#222222', isActive: true },
    ])
    expect(received.usedIn).toEqual([{ id: 'p1', name: 'WHOLE VENUE' }])
    for (const field of ['notes', 'ivvySpaceId', 'venueLinks', 'sharedWith', 'venue']) {
      expect(received).not.toHaveProperty(field)
    }
  })

  it('keeps the owner payload and names every other shared venue', () => {
    const owned = sharedAreaPayload(OWNER_AREA, true)
    expect(owned.isOwner).toBe(true)
    expect(owned.notes).toBe('OWNER ONLY NOTE')
    expect(owned.ivvySpaceId).toBe(42)
    expect(owned.sharedWith).toEqual([
      { venueId: 'v2', name: 'RECEIVER A' },
      { venueId: 'v3', name: 'RECEIVER B' },
    ])
    // The raw relation is replaced by sharedWith for both roles.
    expect(owned).not.toHaveProperty('venueLinks')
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
