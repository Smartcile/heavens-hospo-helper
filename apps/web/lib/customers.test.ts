import { describe, expect, it } from 'vitest'
import { groupUnlinkedBookings, type UnlinkedBookingRow } from '@/lib/customers'

function row(over: Partial<UnlinkedBookingRow> = {}): UnlinkedBookingRow {
  return {
    id: 'b1',
    venueId: 'v1',
    date: '2026-11-12',
    startTime: '18:00',
    endTime: '20:00',
    partySize: 2,
    contactName: 'ADA LOVELACE',
    contactPhone: '021 555 1234',
    contactEmail: 'ada@example.com',
    status: 'CONFIRMED',
    notes: null,
    ...over,
  }
}

describe('groupUnlinkedBookings', () => {
  it('groups by normalised phone first, then email, then name, per venue', () => {
    const { groups } = groupUnlinkedBookings([
      row({ id: 'b1', contactPhone: '021 555 1234' }),
      row({ id: 'b2', contactPhone: '+64 21 555 1234', date: '2026-11-13' }),
      row({ id: 'b3', contactPhone: null, contactEmail: 'ADA@example.com', contactName: 'A L' }),
      row({ id: 'b4', contactPhone: null, contactEmail: null, contactName: 'ada lovelace' }),
    ])

    // b3's email is the same person? No: email vs phone are different groups
    // (group key binds a row to exactly one discriminator); b1+b2 share phone.
    expect(groups.find((g) => g.bookingIds.includes('b1'))?.bookingIds).toEqual(['b2', 'b1'])
    expect(groups.find((g) => g.bookingIds.includes('b3'))?.count).toBe(1)
    expect(groups.find((g) => g.bookingIds.includes('b4'))?.count).toBe(1)
    // Different venues never merge.
    const otherVenue = groupUnlinkedBookings([
      row({ id: 'b1', venueId: 'v1' }),
      row({ id: 'b2', venueId: 'v2' }),
    ])
    expect(otherVenue.groups).toHaveLength(2)
  })

  it('skips SPACE HOLD bookings', () => {
    const { groups } = groupUnlinkedBookings([
      row({ id: 'hold', notes: 'SPACE HOLD' }),
      row({ id: 'real' }),
    ])
    expect(groups.flatMap((g) => g.bookingIds)).toEqual(['real'])
  })

  it('caps groups and ids per group and reports truncation', () => {
    const rows = Array.from({ length: 4 }, (_, i) =>
      row({ id: `b${i}`, contactName: `PERSON ${i}`, contactPhone: `021 555 00${i}0` }),
    )
    const { groups, truncated } = groupUnlinkedBookings(rows, { maxGroups: 2, maxIds: 1 })
    expect(groups).toHaveLength(2)
    expect(truncated).toBe(true)

    const { groups: capped } = groupUnlinkedBookings(
      [row({ id: 'b1' }), row({ id: 'b2' })],
      { maxIds: 1 },
    )
    expect(capped[0].count).toBe(2)
    expect(capped[0].bookingIds).toHaveLength(1)
  })

  it('filters by raw or normalised search', () => {
    const rows = [
      row({ id: 'ada', contactName: 'ADA', contactPhone: '021 555 1234', contactEmail: 'ada@example.com' }),
      row({ id: 'bob', contactName: 'BOB', contactPhone: '021 999 8888', contactEmail: 'bob@example.com' }),
    ]
    expect(groupUnlinkedBookings(rows, { search: '+64 21 555 1234' }).groups.flatMap((g) => g.bookingIds)).toEqual([
      'ada',
    ])
    expect(groupUnlinkedBookings(rows, { search: 'bob@example.com' }).groups.flatMap((g) => g.bookingIds)).toEqual([
      'bob',
    ])
  })

  it('sorts groups by most recent booking date', () => {
    const { groups } = groupUnlinkedBookings([
      row({ id: 'old', contactName: 'OLD', contactPhone: '0211111111', date: '2026-01-01' }),
      row({ id: 'new', contactName: 'NEW', contactPhone: '0212222222', date: '2026-12-01' }),
    ])
    expect(groups.map((g) => g.name)).toEqual(['NEW', 'OLD'])
  })
})
