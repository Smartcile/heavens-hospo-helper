// Pure helpers for linking bookings/events to a Customer record (#119).
// Kept Prisma-free so the boot backfill planner (packages/db) and the client-
// safe side of the app can import them too.

import type { CustomerIdentity } from './customer-match'

/**
 * Room holds are bookings with the internal `SPACE HOLD` note marker (there is
 * no hold column). They are not people and must never create or match a
 * Customer record.
 */
export function isSpaceHold(notes: string | null | undefined): boolean {
  return typeof notes === 'string' && notes.toUpperCase().includes('SPACE HOLD')
}

export interface BookingContactLike {
  contactName?: string | null
  contactPhone?: string | null
  contactEmail?: string | null
}

export function bookingContactIdentity(contact: BookingContactLike): CustomerIdentity {
  return {
    name: contact.contactName ?? null,
    phone: contact.contactPhone ?? null,
    email: contact.contactEmail ?? null,
  }
}

export interface EventContactLike {
  contactName?: string | null
  contactPhone?: string | null
  contactEmail?: string | null
}

/**
 * An Event's contact fields only. The event name is a title ("WEDDING"), not a
 * person, so it is deliberately not used as a fallback customer name.
 */
export function eventContactIdentity(event: EventContactLike): CustomerIdentity {
  return {
    name: event.contactName ?? null,
    phone: event.contactPhone ?? null,
    email: event.contactEmail ?? null,
  }
}

export function hasContactIdentity(identity: CustomerIdentity): boolean {
  return Boolean(
    (identity.name && identity.name.trim()) ||
      (identity.email && identity.email.trim()) ||
      (identity.phone && identity.phone.trim()),
  )
}
