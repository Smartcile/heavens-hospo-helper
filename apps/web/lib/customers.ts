// Pure helpers for the real Customer directory and the UNLINKED BOOKINGS
// panel (#119). Prisma-free so both can be unit tested.

import { normaliseEmail, normalisePhone } from './customer-match'
import { isSpaceHold } from './customer-link'

export const CUSTOMER_LIST_LIMIT = 500
export const UNLINKED_GROUP_LIMIT = 200
export const UNLINKED_IDS_PER_GROUP = 100
export const CUSTOMER_TIMELINE_LIMIT = 100
export const LINK_BOOKINGS_LIMIT = 200

export interface UnlinkedBookingRow {
  id: string
  venueId: string
  date: Date | string
  startTime: string
  endTime: string
  partySize: number
  contactName: string
  contactPhone: string | null
  contactEmail: string | null
  status: string
  notes: string | null
}

export interface UnlinkedBookingGroup {
  key: string
  venueId: string
  name: string
  phone: string | null
  email: string | null
  count: number
  bookingIds: string[]
  lastDate: string
}

function dateKeyOf(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function matchesSearch(booking: UnlinkedBookingRow, search: string): boolean {
  const s = search.trim().toLowerCase()
  if (!s) return true
  const name = (booking.contactName ?? '').toLowerCase()
  const email = (booking.contactEmail ?? '').toLowerCase()
  const phone = (booking.contactPhone ?? '').toLowerCase()
  if (name.includes(s) || email.includes(s) || phone.includes(s)) return true
  const emailKey = normaliseEmail(s)
  if (emailKey && normaliseEmail(booking.contactEmail) === emailKey) return true
  const phoneKey = normalisePhone(s)
  if (phoneKey && normalisePhone(booking.contactPhone) === phoneKey) return true
  return false
}

/**
 * Group live unlinked bookings the way the old customers page grouped all
 * bookings: same phone (normalised) -> same email -> same name, per venue.
 * SPACE HOLD bookings never appear.
 */
export function groupUnlinkedBookings(
  rows: UnlinkedBookingRow[],
  opts: { search?: string; maxGroups?: number; maxIds?: number } = {},
): { groups: UnlinkedBookingGroup[]; truncated: boolean } {
  const maxGroups = opts.maxGroups ?? UNLINKED_GROUP_LIMIT
  const maxIds = opts.maxIds ?? UNLINKED_IDS_PER_GROUP
  const search = opts.search ?? ''

  const sorted = rows
    .filter((b) => !isSpaceHold(b.notes))
    .filter((b) => matchesSearch(b, search))
    .slice()
    .sort((a, b) => {
      const d = dateKeyOf(b.date).localeCompare(dateKeyOf(a.date))
      if (d !== 0) return d
      const t = b.startTime.localeCompare(a.startTime)
      if (t !== 0) return t
      return a.id.localeCompare(b.id)
    })

  const map = new Map<string, UnlinkedBookingGroup>()
  for (const b of sorted) {
    const phoneKey = normalisePhone(b.contactPhone)
    const emailKey = normaliseEmail(b.contactEmail)
    const name = (b.contactName ?? '').toUpperCase().trim()
    const discriminator = phoneKey ? `p:${phoneKey}` : emailKey ? `e:${emailKey}` : `n:${name}`
    const key = `${b.venueId}|${discriminator}`
    const existing = map.get(key)
    if (existing) {
      existing.count++
      if (existing.bookingIds.length < maxIds) existing.bookingIds.push(b.id)
      const d = dateKeyOf(b.date)
      if (d > existing.lastDate) existing.lastDate = d
    } else {
      map.set(key, {
        key,
        venueId: b.venueId,
        name: b.contactName,
        phone: b.contactPhone,
        email: b.contactEmail,
        count: 1,
        bookingIds: [b.id],
        lastDate: dateKeyOf(b.date),
      })
    }
  }

  const groups = Array.from(map.values()).sort((a, b) => {
    const d = b.lastDate.localeCompare(a.lastDate)
    return d !== 0 ? d : a.name.localeCompare(b.name)
  })
  const truncated = groups.length > maxGroups
  return { groups: groups.slice(0, maxGroups), truncated }
}
