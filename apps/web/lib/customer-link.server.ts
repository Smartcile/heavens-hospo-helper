// Shared server-side customer linking for every booking / event write path
// (#119). Routes call these instead of re-implementing matching, so the rules
// (email -> phone -> name only when neither, SPACE HOLD skipped, best-effort)
// cannot drift. A resolver failure never blocks the save.

import { prisma } from '@hospo-ops/db'
import { safeResolveCustomer, type CustomerClient } from '@/lib/customer-match'
import {
  bookingContactIdentity,
  eventContactIdentity,
  hasContactIdentity,
  isSpaceHold,
  type BookingContactLike,
  type EventContactLike,
} from '@/lib/customer-link'

export async function resolveBookingCustomerId(
  venueId: string,
  contact: BookingContactLike & { notes?: string | null },
  client: CustomerClient = prisma,
): Promise<string | null> {
  if (isSpaceHold(contact.notes)) return null
  const identity = bookingContactIdentity(contact)
  if (!hasContactIdentity(identity)) return null
  return safeResolveCustomer(client, venueId, identity)
}

export async function resolveEventCustomerId(
  venueId: string,
  event: EventContactLike,
  client: CustomerClient = prisma,
): Promise<string | null> {
  const identity = eventContactIdentity(event)
  if (!hasContactIdentity(identity)) return null
  return safeResolveCustomer(client, venueId, identity)
}
