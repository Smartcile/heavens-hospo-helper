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

export interface StoredEventContact {
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  customerId: string | null
}

/**
 * Decide whether an event save should rewrite `customerId` (#119).
 *
 * Builders send every contact field on every save, so presence alone must not
 * trigger a re-resolve: that would undo a manager UNLINK on the next save and
 * overwrite a manual link. Only a genuine contact change re-resolves:
 *   • unchanged contact  -> `{}` (leave the stored link untouched)
 *   • changed to empty   -> `{ customerId: null }`
 *   • changed to contact -> resolved id, or `{}` when the best-effort resolver
 *     fails (keep the existing link rather than wiping it).
 */
export async function resolveChangedEventCustomer(
  venueId: string,
  existing: StoredEventContact,
  next: EventContactLike,
  client: CustomerClient = prisma,
): Promise<{ customerId?: string | null }> {
  const effective: EventContactLike = {
    contactName: next.contactName !== undefined ? next.contactName : existing.contactName,
    contactEmail: next.contactEmail !== undefined ? next.contactEmail : existing.contactEmail,
    contactPhone: next.contactPhone !== undefined ? next.contactPhone : existing.contactPhone,
  }
  const changed =
    (effective.contactName ?? null) !== (existing.contactName ?? null) ||
    (effective.contactEmail ?? null) !== (existing.contactEmail ?? null) ||
    (effective.contactPhone ?? null) !== (existing.contactPhone ?? null)
  if (!changed) return {}

  if (!hasContactIdentity(eventContactIdentity(effective))) {
    return { customerId: null }
  }

  const resolved = await resolveEventCustomerId(venueId, effective, client)
  if (!resolved) return {}
  return { customerId: resolved }
}
